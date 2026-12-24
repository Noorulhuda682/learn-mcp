-- 0005_semantic_search.sql
-- Semantic search for sales policies and product descriptions.
-- Safe to run multiple times (idempotent) on shared and dedicated databases.
--
-- Adds:
--   1. The pgvector extension and vector(1024) columns matching @cf/baai/bge-m3.
--   2. policy_documents and policy_passages with the company in every key.
--   3. description and description_embedding columns on products.
--   4. Forced row-level security on the new tables with USING + WITH CHECK
--      policies bound to current_setting('app.tenant_id', true).
--   5. Guarded least-privilege grants for the connector and owner roles.
--
-- Every tenant-scoped query must set app.tenant_id per transaction through
-- forTenant() / TenantDatabase.withTenant(); otherwise forced RLS hides all rows.

-- ----------------------------------------------------
-- Step 1: Enable pgvector
-- ----------------------------------------------------
-- Neon supports pgvector in its Postgres databases. If the extension is already
-- enabled, this is a no-op.
CREATE EXTENSION IF NOT EXISTS vector;

-- ----------------------------------------------------
-- Step 2: Policy documents and passages
-- ----------------------------------------------------
-- The company is part of every primary and foreign key so a passage can never
-- reference another company's document.
CREATE TABLE IF NOT EXISTS public.policy_documents (
  org_id       VARCHAR(64) NOT NULL,
  document_id  VARCHAR(100) NOT NULL,
  title        VARCHAR(200) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pk_policy_documents PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS public.policy_passages (
  org_id       VARCHAR(64) NOT NULL,
  document_id  VARCHAR(100) NOT NULL,
  line         INTEGER NOT NULL CHECK (line > 0),
  content      TEXT NOT NULL,
  embedding    vector(1024) NOT NULL,
  CONSTRAINT pk_policy_passages PRIMARY KEY (org_id, document_id, line),
  CONSTRAINT fk_policy_passages_documents
    FOREIGN KEY (org_id, document_id)
    REFERENCES public.policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

-- ----------------------------------------------------
-- Step 3: Product descriptions and their embeddings
-- ----------------------------------------------------
-- Existing products start with NULL description/embedding; npm run embed fills
-- them per tenant inside the tenant transaction, because forced RLS on products
-- hides rows when app.tenant_id is unset.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- ----------------------------------------------------
-- Step 4: Forced row-level security for policy content
-- ----------------------------------------------------
-- ENABLE turns policies on for other roles; FORCE also applies them to the table
-- owner, so even owner queries need app.tenant_id set.
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;

-- Keep products forced too; the new columns inherit its existing org policy.
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;

-- One FOR ALL policy per table with both USING and WITH CHECK. Per-company RLS
-- receives its company only from the per-transaction app.tenant_id setting,
-- never from tool input. (Split read/write policies are dangerous because a
-- write-only policy defaults to USING (true) and permissive policies are ORed.)
DROP POLICY IF EXISTS org_isolation_policy_documents_read ON public.policy_documents;
DROP POLICY IF EXISTS org_isolation_policy_documents_write ON public.policy_documents;
DROP POLICY IF EXISTS org_isolation_policy_documents ON public.policy_documents;
CREATE POLICY org_isolation_policy_documents ON public.policy_documents
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_policy_passages_read ON public.policy_passages;
DROP POLICY IF EXISTS org_isolation_policy_passages_write ON public.policy_passages;
DROP POLICY IF EXISTS org_isolation_policy_passages ON public.policy_passages;
CREATE POLICY org_isolation_policy_passages ON public.policy_passages
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- ----------------------------------------------------
-- Step 5: Least-privilege role setup and grants
-- ----------------------------------------------------
-- Same Neon-compatible guards as 0003_rls_policies.sql and
-- 0004_company_settings.sql: managed Postgres may not have these roles, or may
-- not let the migrating user create/alter/grant to them. In that case skip
-- cleanly; forced RLS above still protects the tables.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['connector_no_bypassrls', 'db_owner'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      BEGIN
        EXECUTE format('ALTER ROLE %I NOBYPASSRLS', role_name);
      EXCEPTION
        WHEN insufficient_privilege OR SQLSTATE '42501' OR undefined_object THEN
          RAISE NOTICE 'Skipping NOBYPASSRLS check for role %: current user lacks permission', role_name;
      END;
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['connector_no_bypassrls', 'db_owner'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      BEGIN
        -- The connector role needs DELETE only on policy tables so an admin
        -- replacement can remove the old document and cascade its passages.
        -- products inherits its existing grants from 0003_rls_policies.sql.
        EXECUTE format(
          'GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_documents, public.policy_passages TO %I',
          role_name
        );
        -- RLS does not apply to TRUNCATE, so deny it explicitly.
        EXECUTE format(
          'REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM %I',
          role_name
        );
      EXCEPTION
        WHEN insufficient_privilege OR SQLSTATE '42501' OR undefined_object THEN
          RAISE NOTICE 'Skipping policy table grants for role %: current user lacks permission', role_name;
      END;
    END IF;
  END LOOP;
END $$;
