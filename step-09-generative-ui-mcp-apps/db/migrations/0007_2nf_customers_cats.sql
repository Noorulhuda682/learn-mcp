-- 0007_2nf_customers_cats.sql: Create 2NF tables customers and categories.
-- Purpose: Remove partial dependencies from staging.flat_sales.
-- In the flat table, customer_name/email/city depend on order_id only
-- (partial key), and product attributes depend on line_number only.
-- These tables are in 2NF: every non‑prime attribute is fully dependent
-- on the entire composite primary key (org_id, <key>).
--
-- org_id is part of every PK and FK — multi‑tenant isolation.
--
-- Run: npx ts-node scripts/run-migrations.ts
--      or: psql DATABASE_URL < 0007_2nf_customers_cats.sql

-- ---- customers table ----
DROP TABLE IF EXISTS public.customers;

CREATE TABLE public.customers (
  org_id        VARCHAR(50) NOT NULL,
  customer_id   VARCHAR(50) NOT NULL,
  customer_name VARCHAR(100) NOT NULL,
  customer_email VARCHAR(100) NOT NULL,
  customer_city VARCHAR(50) NOT NULL,

  CONSTRAINT pk_customers PRIMARY KEY (org_id, customer_id),

  -- Org‑scoped UNIQUE: no two rows in the same company may share
  -- the same email address.
  CONSTRAINT uq_customers_email UNIQUE (org_id, customer_email)
);

-- ---- categories table ----
DROP TABLE IF EXISTS public.categories;

CREATE TABLE public.categories (
  org_id          VARCHAR(50) NOT NULL,
  category_id     VARCHAR(50) NOT NULL,
  category_name   VARCHAR(50) NOT NULL,

  CONSTRAINT pk_categories PRIMARY KEY (org_id, category_id),

  -- Org‑scoped UNIQUE: each company may define its own categories,
  -- but within a company the name must be unique.
  CONSTRAINT uq_categories_name UNIQUE (org_id, category_name)
);