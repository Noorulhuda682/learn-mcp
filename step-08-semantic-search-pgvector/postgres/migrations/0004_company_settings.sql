-- 0004_company_settings.sql
-- Per-company settings for the multi-tenant sales server. One row per company,
-- guarded by the same forced row-level security and connector role as the
-- business tables. Missing rows use the defaults in the application.
--
-- The company ID is never supplied by a tool input: it is set per transaction
-- by forTenant() through set_config('app.tenant_id', $1, true). Both USING and
-- WITH CHECK bind the row to that company, so a tenant can neither read another
-- company's settings nor write a row for another org_id.

CREATE TABLE IF NOT EXISTS public.company_settings (
  org_id            VARCHAR(64) PRIMARY KEY,
  currency          VARCHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start INTEGER NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold   NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_isolation_company_settings ON public.company_settings;
CREATE POLICY org_isolation_company_settings ON public.company_settings
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Role grants are best effort, exactly as in 0003_rls_policies.sql. Managed
-- Postgres such as Neon may not have these roles, or may not let the migrating
-- user grant to them. In that case the grants are skipped and the forced RLS
-- above still protects the table. GRANT/REVOKE on a missing role would abort the
-- whole migration, so each role is checked first and each statement is guarded.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['connector_no_bypassrls', 'db_owner'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      BEGIN
        IF role_name = 'connector_no_bypassrls' THEN
          EXECUTE format(
            'GRANT SELECT, INSERT, UPDATE ON public.company_settings TO %I',
            role_name
          );
        ELSE
          EXECUTE format(
            'GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_settings TO %I',
            role_name
          );
        END IF;
        -- RLS does not apply to TRUNCATE, so deny it explicitly.
        EXECUTE format(
          'REVOKE TRUNCATE ON public.company_settings FROM %I',
          role_name
        );
      EXCEPTION
        WHEN insufficient_privilege OR undefined_object OR undefined_table THEN
          RAISE NOTICE 'Skipping company_settings grants for role %: current user lacks permission', role_name;
      END;
    END IF;
  END LOOP;
END $$;
