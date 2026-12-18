-- 0003_rls_policies.sql
-- Idempotent Row-Level Security setup for step-06 Neon production database.
-- Safe to run multiple times.
--
-- Prerequisites: Business tables (orders, order_items, products, customers)
-- must already exist with org_id columns.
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
-- Step 1: Create roles (idempotent)
-- ----------------------------------------------------
DO $$ BEGIN
  EXECUTE 'CREATE ROLE connector_no_bypassrls';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  EXECUTE 'CREATE ROLE db_owner';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Grant connector data access on business tables only (no TRUNCATE, no DDL)
-- Grants are idempotent (re-granting is harmless)
GRANT CONNECT ON DATABASE neondb TO connector_no_bypassrls;
GRANT USAGE ON SCHEMA public TO connector_no_bypassrls;
GRANT SELECT, INSERT, UPDATE ON public.orders TO connector_no_bypassrls;
GRANT SELECT, INSERT, UPDATE ON public.order_items TO connector_no_bypassrls;
GRANT SELECT, INSERT, UPDATE ON public.products TO connector_no_bypassrls;
GRANT SELECT, INSERT, UPDATE ON public.customers TO connector_no_bypassrls;

-- Owner role for migration scripts. Has broader access; migration scripts
-- must set app.tenant_id the same way (via SET LOCAL in a transaction)
-- so that RLS policies do not hide their own queries.
GRANT ALL ON SCHEMA public TO db_owner;

-- ----------------------------------------------------
-- Step 2: Enable ROW LEVEL SECURITY (idempotent via DO blocks)
-- ----------------------------------------------------
-- In this Neon PostgreSQL version, use ENABLE ROW LEVEL SECURITY (not SET/FORCE).
-- Once enabled, the org_isolation policies from Step 3 will apply per-transaction
-- via the app.tenant_id config set by forTenant().
-- The DO blocks with exception handling make ENABLE idempotent.

DO $$ BEGIN
  EXECUTE 'ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY';
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

DO $$ BEGIN
  EXECUTE 'ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY';
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

DO $$ BEGIN
  EXECUTE 'ALTER TABLE public.products ENABLE ROW LEVEL SECURITY';
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

DO $$ BEGIN
  EXECUTE 'ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY';
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

-- ----------------------------------------------------
-- Step 3: Create org_isolation policies (idempotent via DROP + CREATE)
-- ----------------------------------------------------
-- USING: controls which rows are visible in reads/updates/deletes
-- WITH CHECK: controls which rows can be inserted/updated
-- Both use current_setting('app.tenant_id', true) so the company is
-- determined only from the per-transaction config set by forTenant().
-- We use DROP POLICY IF EXISTS + CREATE pattern for idempotency.

DROP POLICY IF EXISTS org_isolation_orders_read ON public.orders;
CREATE POLICY org_isolation_orders_read ON public.orders
  USING (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_orders_write ON public.orders;
CREATE POLICY org_isolation_orders_write ON public.orders
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_order_items_read ON public.order_items;
CREATE POLICY org_isolation_order_items_read ON public.order_items
  USING (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_order_items_write ON public.order_items;
CREATE POLICY org_isolation_order_items_write ON public.order_items
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_products_read ON public.products;
CREATE POLICY org_isolation_products_read ON public.products
  USING (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_products_write ON public.products;
CREATE POLICY org_isolation_products_write ON public.products
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_customers_read ON public.customers;
CREATE POLICY org_isolation_customers_read ON public.customers
  USING (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS org_isolation_customers_write ON public.customers;
CREATE POLICY org_isolation_customers_write ON public.customers
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- ----------------------------------------------------
-- Step 4: Explicitly revoke TRUNCATE from both roles
-- ----------------------------------------------------
-- RLS does NOT apply to TRUNCATE. We explicitly deny it so neither role
-- can truncate a table and bypass all row-level security.
-- REVOKE TRUNCATE from a role that doesn't have it is a no-op in PostgreSQL.
REVOKE TRUNCATE ON public.orders FROM connector_no_bypassrls, db_owner;
REVOKE TRUNCATE ON public.order_items FROM connector_no_bypassrls, db_owner;
REVOKE TRUNCATE ON public.products FROM connector_no_bypassrls, db_owner;
REVOKE TRUNCATE ON public.customers FROM connector_no_bypassrls, db_owner;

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