-- 0006_1nf_order_items.sql: Create 1NF table order_items.
-- Purpose: Split the flat/denormalized line items from staging.flat_sales
-- into atomic rows — one product per row. This table is in 1NF because
-- every column holds a single atomic value and there are no repeating
-- groups. The extra_products multi-product column from flat_sales is
-- handled by having separate rows in order_items instead.
--
-- org_id is included in the composite primary key and all foreign keys
-- so rows can never reference another company's data.
--
-- Run: npx ts-node scripts/run-migrations.ts
--      or: psql DATABASE_URL < 0006_1nf_order_items.sql
--
-- NOTE: Foreign keys are DEFERRABLE INITIALLY DEFERRED so they can be
-- validated after all tables (orders, products) are created in later
-- migrations. This is intentional for the demo/schema-learning schema.

-- Drop if re‑running (idempotent for development).
DROP TABLE IF EXISTS public.order_items;

-- Create order_items in 1NF — one row per product per order line.
CREATE TABLE public.order_items (
  org_id        VARCHAR(50) NOT NULL,
  order_id      VARCHAR(20) NOT NULL,
  product_id    VARCHAR(50) NOT NULL,
  quantity      INTEGER     NOT NULL CHECK (quantity > 0),
  unit_price    NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),

  -- Composite primary key: org + order + product guarantees uniqueness
  -- of each line item and prevents cross‑company references.
  CONSTRAINT pk_order_items PRIMARY KEY (org_id, order_id, product_id),

  -- Foreign key to orders — org and order must both match.
  -- DEFERRABLE INITIALLY DEFERRED so the check happens after all tables
  -- are created in the migration sequence.
  CONSTRAINT fk_order_items_orders
    FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id) DEFERRABLE INITIALLY DEFERRED,

  -- Foreign key to products — org and product must both match.
  CONSTRAINT fk_order_items_products
    FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id) DEFERRABLE INITIALLY DEFERRED
);