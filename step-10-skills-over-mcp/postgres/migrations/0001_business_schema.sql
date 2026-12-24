-- 0001_business_schema.sql
-- Baseline business schema for every tenant database (shared and dedicated).
-- The tables follow the 3NF design from steps 5 and 6: every row carries org_id,
-- and every primary key and foreign key includes org_id so one company can never
-- reference another company's rows.
--
-- Idempotent: existing databases from step 6 already have these tables, so
-- CREATE TABLE IF NOT EXISTS lets the migration runner record this baseline
-- without rewriting them. New dedicated tenant databases get the same tables.

CREATE TABLE IF NOT EXISTS public.categories (
  org_id        VARCHAR(64) NOT NULL,
  category_id   VARCHAR(50) NOT NULL,
  category_name VARCHAR(50) NOT NULL,
  CONSTRAINT pk_categories PRIMARY KEY (org_id, category_id),
  CONSTRAINT uq_categories_name UNIQUE (org_id, category_name)
);

CREATE TABLE IF NOT EXISTS public.customers (
  org_id         VARCHAR(64) NOT NULL,
  customer_id    VARCHAR(50) NOT NULL,
  customer_name  VARCHAR(100) NOT NULL,
  customer_email VARCHAR(100) NOT NULL,
  customer_city  VARCHAR(50) NOT NULL,
  CONSTRAINT pk_customers PRIMARY KEY (org_id, customer_id),
  CONSTRAINT uq_customers_email UNIQUE (org_id, customer_email)
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id        VARCHAR(64) NOT NULL,
  product_id    VARCHAR(50) NOT NULL,
  product_name  VARCHAR(100) NOT NULL,
  category_id   VARCHAR(50) NOT NULL,
  unit_price    NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),
  CONSTRAINT pk_products PRIMARY KEY (org_id, product_id),
  CONSTRAINT fk_products_categories
    FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE IF NOT EXISTS public.orders (
  org_id      VARCHAR(64) NOT NULL,
  order_id    VARCHAR(50) NOT NULL,
  order_date  DATE NOT NULL,
  customer_id VARCHAR(50) NOT NULL,
  CONSTRAINT pk_orders PRIMARY KEY (org_id, order_id),
  CONSTRAINT fk_orders_customers
    FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id     VARCHAR(64) NOT NULL,
  order_id   VARCHAR(50) NOT NULL,
  product_id VARCHAR(50) NOT NULL,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),
  CONSTRAINT pk_order_items PRIMARY KEY (org_id, order_id, product_id),
  CONSTRAINT fk_order_items_orders
    FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT fk_order_items_products
    FOREIGN KEY (org_id, product_id)
    REFERENCES public.products (org_id, product_id) DEFERRABLE INITIALLY DEFERRED
);
