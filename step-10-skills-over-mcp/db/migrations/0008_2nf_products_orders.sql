-- 0008_2nf_products_orders.sql: Create 2NF tables products and orders.
-- Purpose: Continue removing partial dependencies from staging.flat_sales.
-- Products table holds catalog‑level info (name, category, current price).
-- Orders table holds order‑level metadata (date, customer link).
-- Both are in 2NF: all non‑key columns depend on the full composite PK
-- (org_id, <key>), not just part of it.
--
-- org_id is part of every PK and FK — multi‑tenant isolation.
--
-- Run: npx ts-node scripts/run-migrations.ts
--      or: psql DATABASE_URL < 0008_2nf_products_orders.sql

-- ---- products table ----
DROP TABLE IF EXISTS public.products;

CREATE TABLE public.products (
  org_id         VARCHAR(50) NOT NULL,
  product_id     VARCHAR(50) NOT NULL,
  product_name   VARCHAR(100) NOT NULL,
  category_id    VARCHAR(50) NOT NULL,
  unit_price     NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),

  CONSTRAINT pk_products PRIMARY KEY (org_id, product_id),

  -- Foreign key to categories — org and category must both match.
  CONSTRAINT fk_products_categories
    FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

-- ---- orders table ----
DROP TABLE IF EXISTS public.orders;

CREATE TABLE public.orders (
  org_id       VARCHAR(50) NOT NULL,
  order_id     VARCHAR(20) NOT NULL,
  order_date   DATE NOT NULL,
  customer_id  VARCHAR(50) NOT NULL,

  CONSTRAINT pk_orders PRIMARY KEY (org_id, order_id),

  -- Foreign key to customers — org and customer must both match.
  CONSTRAINT fk_orders_customers
    FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);