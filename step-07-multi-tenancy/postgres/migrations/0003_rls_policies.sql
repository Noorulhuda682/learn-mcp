-- 0003_rls_policies.sql
-- Idempotent Row-Level Security setup for step-06 Neon production database.
-- Safe to run multiple times.
--
-- Prerequisites: Business tables (orders, order_items, products, customers,
-- categories) must already exist with org_id columns.
--
-- This migration:
--   1. Creates a least-privilege connector role (NOBYPASSRLS) that cannot skip RLS
--   2. Creates an owner role for migration scripts (must set app.tenant_id same way)
--   3. Enables ROW LEVEL SECURITY on all business tables (applies policies to owners too)
--      The policies use current_setting('app.tenant_id', true) for per-company isolation.
--      Once RLS is enabled, even the table owner (db_owner) respects the policies.
--   4. Creates org_isolation policies on each table using USING and WITH CHECK with
--      current_setting('app.tenant_id', true)
--   5. Explicitly Revokes TRUNCATE from both roles (RLS does not apply to TRUNCATE)
-- All statements are idempotent (safe to run multiple times via DROP IF EXISTS +
-- CREATE pattern).

-- ----------------------------------------------------
-- Step 1: Create roles (best effort)
-- ----------------------------------------------------
-- Role creation is a convenience on self-managed Postgres. Managed Postgres such
-- as Neon may refuse CREATE ROLE or ALTER ROLE even for the database owner. Role
-- setup is therefore best effort: if it is not allowed, this migration skips it
-- and continues to the RLS section below. FORCE ROW LEVEL SECURITY is the actual
-- guarantee, and it applies to the migration/table owner too.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['connector_no_bypassrls', 'db_owner'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      BEGIN
        EXECUTE format('CREATE ROLE %I', role_name);
      EXCEPTION
        WHEN insufficient_privilege OR SQLSTATE '42501' OR undefined_object THEN
          RAISE NOTICE 'Skipping role %: current user cannot create roles on this server', role_name;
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
        EXECUTE format(
          'ALTER ROLE %I LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE',
          role_name
        );
      EXCEPTION
        WHEN insufficient_privilege OR SQLSTATE '42501' OR undefined_object THEN
          RAISE NOTICE 'Skipping ALTER ROLE %: current user lacks permission on this server', role_name;
      END;
    END IF;
  END LOOP;
END $$;

-- Grant connector data access on business tables only (no TRUNCATE, no DDL).
-- Grants are idempotent (re-granting is harmless). Use current_database() so the
-- migration also works on local test databases and dedicated tenant databases.
-- If the role was not created (or the current user cannot grant to it), skip the
-- grants; the RLS statements below still run.
DO $$
DECLARE
  role_name text := 'connector_no_bypassrls';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
    BEGIN
      EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), role_name);
      EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', role_name);
      EXECUTE format(
        'GRANT SELECT, INSERT, UPDATE ON public.orders, public.order_items, public.products, public.customers, public.categories TO %I',
        role_name
      );
    EXCEPTION
      WHEN insufficient_privilege OR SQLSTATE '42501' OR undefined_object THEN
        RAISE NOTICE 'Skipping connector role grants: current user lacks permission on this server';
    END;
  END IF;
END $$;

-- Owner role for migration scripts. Has broader access; migration scripts
-- must set app.tenant_id the same way (via SET LOCAL in a transaction)
-- so that RLS policies do not hide their own queries.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'db_owner') THEN
    BEGIN
      EXECUTE 'GRANT ALL ON SCHEMA public TO db_owner';
    EXCEPTION
      WHEN insufficient_privilege OR SQLSTATE '42501' OR undefined_object THEN
        RAISE NOTICE 'Skipping db_owner schema grant: current user lacks permission on this server';
    END;
  END IF;
END $$;

-- ----------------------------------------------------
-- Step 2: Enable and force ROW LEVEL SECURITY on all business tables
-- ----------------------------------------------------
-- ENABLE turns the policies on for other roles. FORCE also applies them to the
-- table owner, so even the owner's queries need app.tenant_id set.
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;

-- ----------------------------------------------------
-- Step 3: Create org_isolation policies (idempotent via DROP + CREATE)
-- ----------------------------------------------------
-- One FOR ALL policy per table, with both USING and WITH CHECK. Splitting a
-- table into separate read and write policies is dangerous: a write policy
-- without USING defaults to USING (true), and permissive policies are ORed,
-- which would let a tenant read every company's rows.
-- Both clauses use current_setting('app.tenant_id', true) so the company is
-- determined only from the per-transaction config set by forTenant().

DROP POLICY IF EXISTS org_isolation_orders_read ON public.orders;
DROP POLICY IF EXISTS org_isolation_orders_write ON public.orders;
DROP POLICY IF EXISTS org_isolation_orders ON public.orders;
CREATE POLICY org_isolation_orders ON public.orders
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_order_items_read ON public.order_items;
DROP POLICY IF EXISTS org_isolation_order_items_write ON public.order_items;
DROP POLICY IF EXISTS org_isolation_order_items ON public.order_items;
CREATE POLICY org_isolation_order_items ON public.order_items
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_products_read ON public.products;
DROP POLICY IF EXISTS org_isolation_products_write ON public.products;
DROP POLICY IF EXISTS org_isolation_products ON public.products;
CREATE POLICY org_isolation_products ON public.products
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_customers_read ON public.customers;
DROP POLICY IF EXISTS org_isolation_customers_write ON public.customers;
DROP POLICY IF EXISTS org_isolation_customers ON public.customers;
CREATE POLICY org_isolation_customers ON public.customers
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_categories ON public.categories;
CREATE POLICY org_isolation_categories ON public.categories
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- ----------------------------------------------------
-- Step 4: Explicitly revoke TRUNCATE from both roles
-- ----------------------------------------------------
-- RLS does NOT apply to TRUNCATE. We explicitly deny it so neither role
-- can truncate a table and bypass all row-level security.
-- REVOKE TRUNCATE from a role that doesn't have it is a no-op in PostgreSQL.
-- On managed Postgres, the role may not exist or the current user may not own
-- the table; in that case skip cleanly. The ENABLE/FORCE/policy statements
-- above have already run.
DO $$
DECLARE
  role_name text;
  table_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['connector_no_bypassrls', 'db_owner'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      BEGIN
        FOREACH table_name IN ARRAY ARRAY[
          'orders', 'order_items', 'products', 'customers', 'categories'
        ] LOOP
          EXECUTE format('REVOKE TRUNCATE ON public.%I FROM %I', table_name, role_name);
        END LOOP;
      EXCEPTION
        WHEN insufficient_privilege OR SQLSTATE '42501' OR undefined_object THEN
          RAISE NOTICE 'Skipping TRUNCATE revoke for role %: current user lacks permission', role_name;
      END;
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------
-- Step 5: Grant the connector role to the auth database user
-- ----------------------------------------------------
-- The Better Auth connector role should be switched to connector_no_bypassrls.
-- This is a migration-time setup step; the Worker code does not connect as
-- this role directly - tools connect as the "connector" role enforced by
-- Better Auth, and RLS policies filter rows per-transaction.
--
-- To apply in production after migration:
--   ALTER ROLE existing_connector_role SET custum_role = 'connector_no_bypassrls';
--   Or recreate the connector role with the desired privileges.

-- ----------------------------------------------------
-- IMPORTANT NOTES FOR MIGRATION SCRIPTS AND SEED DATA
-- ----------------------------------------------------
-- Any migration script (run-migrations.ts) or seed data script that:
--   - Creates business tables
--   - Inserts sample data
--   - Runs any queries against business tables
-- Must wrap its operations in the forTenant() pattern, or explicitly set:
--
--   SELECT set_config('app.tenant_id', '<orgId>', true);
--
-- Before running any queries, and reset it after. Since ROW LEVEL SECURITY
-- is set, the db_owner role will see NO rows unless the config
-- is explicitly set. This ensures that even schema creators cannot accidentally
-- view or modify data belonging to another company.
--
-- Example pattern (in TypeScript migration scripts):
--   import { forTenant } from '../src/tenant/tenant';
--   import { Pool } from 'pg';
--   const pool = new Pool({ connectionString: process.env.DATABASE_URL });
--   await forTenant(pool, { userId: 'system', orgId: 'acme-corp', role: 'admin' },
--     async (client) => { await client.query('INSERT INTO ...'); }
--   );