-- 0007_company_playbook.sql
-- Per-company playbook settings served as the `company-playbook` skill. One row
-- per company, guarded by the same forced row-level security and connector role
-- as the other business tables. Missing rows (or NULL fields) render as "not set".
--
-- The company ID is never supplied by a tool input: it is set per transaction
-- by forTenant() through set_config('app.tenant_id', $1, true). Both USING and
-- WITH CHECK bind the row to that company, so a tenant can neither read another
-- company's playbook nor write a row for another org_id.

CREATE TABLE IF NOT EXISTS public.company_playbooks (
  org_id         VARCHAR(64) PRIMARY KEY,
  sales_targets  TEXT CHECK (sales_targets IS NULL OR char_length(sales_targets) <= 1000),
  product_terms  TEXT CHECK (product_terms IS NULL OR char_length(product_terms) <= 1000),
  signoff_steps  TEXT CHECK (signoff_steps IS NULL OR char_length(signoff_steps) <= 1000),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_isolation_company_playbooks ON public.company_playbooks;
CREATE POLICY org_isolation_company_playbooks ON public.company_playbooks
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Role grants are best effort, exactly as in 0003_rls_policies.sql and
-- 0004_company_settings.sql. Managed Postgres such as Neon may not have these
-- roles, or may not let the migrating user grant to them; forced RLS above
-- still protects the table.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['connector_no_bypassrls', 'db_owner'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      BEGIN
        IF role_name = 'connector_no_bypassrls' THEN
          EXECUTE format(
            'GRANT SELECT, INSERT, UPDATE ON public.company_playbooks TO %I',
            role_name
          );
        ELSE
          EXECUTE format(
            'GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_playbooks TO %I',
            role_name
          );
        END IF;
        -- RLS does not apply to TRUNCATE, so deny it explicitly.
        EXECUTE format(
          'REVOKE TRUNCATE ON public.company_playbooks FROM %I',
          role_name
        );
      EXCEPTION
        WHEN insufficient_privilege OR SQLSTATE '42501' OR undefined_object OR undefined_table THEN
          RAISE NOTICE 'Skipping company_playbooks grants for role %: current user lacks permission', role_name;
      END;
    END IF;
  END LOOP;
END $$;
