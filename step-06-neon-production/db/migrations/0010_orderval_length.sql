-- 0010_orderval_length.sql: Widen order_id and org_id columns to accommodate UUIDs and full org IDs.
--
-- The order_id column is VARCHAR(20) but gen_random_uuid() produces 36-char UUIDs.
-- The org_id column may be too narrow for some org IDs.
--
-- Run: npx ts-node scripts/run-migrations.ts
--      or: psql DATABASE_URL < 0010_orderval_length.sql

-- Widen order_id on orders table from VARCHAR(20) to VARCHAR(50)
ALTER TABLE public.orders ALTER COLUMN order_id TYPE VARCHAR(50);

-- Widen order_id on order_items table from VARCHAR(20) to VARCHAR(50)
ALTER TABLE public.order_items ALTER COLUMN order_id TYPE VARCHAR(50);

-- Ensure org_id is VARCHAR(64) on all business tables
ALTER TABLE public.orders ALTER COLUMN org_id TYPE VARCHAR(64);
ALTER TABLE public.order_items ALTER COLUMN org_id TYPE VARCHAR(64);
ALTER TABLE public.products ALTER COLUMN org_id TYPE VARCHAR(64);
ALTER TABLE public.customers ALTER COLUMN org_id TYPE VARCHAR(64);
ALTER TABLE public.categories ALTER COLUMN org_id TYPE VARCHAR(64);

