-- 0004_normalize_2nf.sql: Normalize to 2NF (Partial Dependency Removal).
-- Problem: In staging.flat_sales, customer facts (name, email, city) depend on
-- order_id only, while product facts depend on the line/product. This is a
-- partial dependency: non-key columns depend on only part of the primary key
-- (order_id, line_number). 2NF requires that ALL non-key columns depend on
-- the entire primary key.
--
-- Action: Split the flat table into four relation variables:
--   1. customers(customer_id PK, name, email, city)
--   2. products(product_id PK, name, category, price)
--   3. orders(order_id PK, order_date, customer_id FK)
--   4. order_lines(line_num, order_id FK, product_id FK, quantity, extra_products)
--
-- We keep the original staging.flat_sales data as a historical reference
-- but the production data now lives in the normalized schema.

-- Step 1: Create the customers table (was previously repeated per order line)
CREATE TABLE IF NOT EXISTS public.customers (
  customer_id   VARCHAR(50) PRIMARY KEY,
  customer_name VARCHAR(100) NOT NULL,
  customer_email VARCHAR(100) NOT NULL,
  customer_city VARCHAR(50) NOT NULL
);

-- Step 2: Create the products table (product attributes that appeared on every line)
CREATE TABLE IF NOT EXISTS public.products (
  product_id    VARCHAR(50) PRIMARY KEY,
  product_name  VARCHAR(100) NOT NULL,
  product_category VARCHAR(50) NOT NULL,
  product_price NUMERIC(10,2) NOT NULL
);

-- Step 3: Create the orders table (order metadata + customer link)
CREATE TABLE IF NOT EXISTS public.orders (
  order_id      VARCHAR(20) PRIMARY KEY,
  order_date    DATE NOT NULL,
  customer_id   VARCHAR(50) REFERENCES public.customers(customer_id)
);

-- Step 4: Create the order_lines table (the "line" entity, many per order)
CREATE TABLE IF NOT EXISTS public.order_lines (
  line_id       SERIAL PRIMARY KEY,
  order_id      VARCHAR(20) NOT NULL REFERENCES public.orders(order_id),
  product_id    VARCHAR(50) REFERENCES public.products(product_id),
  quantity      INTEGER NOT NULL DEFAULT 1,
  extra_products TEXT  -- comma-separated, for rows with multiple products
);

-- Step 5: Populate customers — derive one row per unique customer_name/email/city
-- from staging.flat_sales. We use DISTINCT ON to pick one representative row
-- per customer (all their rows have the same facts, which is the whole point
-- of the normalization exercise).
INSERT INTO public.customers (customer_id, customer_name, customer_email, customer_city)
SELECT DISTINCT
  customer_name || '_' || customer_email || '_' || customer_city AS customer_id,
  customer_name,
  customer_email,
  customer_city
FROM staging.flat_sales
ORDER BY customer_name, customer_email, customer_city;

-- Step 6: Populate products — derive one row per unique product_name/category/price
INSERT INTO public.products (product_id, product_name, product_category, product_price)
SELECT DISTINCT
  product_name || '_' || product_category || '_' || product_price AS product_id,
  product_name,
  product_category,
  product_price
FROM staging.flat_sales
ORDER BY product_name, product_category, product_price;

-- Step 7: Populate orders — one row per unique order_id with its order_date and customer_id
INSERT INTO public.orders (order_id, order_date, customer_id)
SELECT DISTINCT ON (order_id)
  order_id,
  order_date,
  customer_name || '_' || customer_email || '_' || customer_city AS customer_id
FROM staging.flat_sales
ORDER BY order_id, customer_name, customer_email, customer_city;

-- Step 8: Populate order_lines — one row per (order_id, line_number) with product link
-- We map product_name -> product_id by lookup, and keep quantity and extra_products
INSERT INTO public.order_lines (order_id, product_id, quantity, extra_products)
SELECT
  f.order_id,
  -- Simple mapping: find product_id by matching name+category+price
  (SELECT product_id FROM public.products p2
   WHERE p2.product_name = f.product_name
     AND p2.product_category = f.product_category
     AND p2.product_price = f.product_price
   LIMIT 1) AS product_id,
  f.quantity,
  f.extra_products
FROM staging.flat_sales f
ORDER BY f.order_id, f.line_number;

-- Step 9: Optional — keep flat_sales as historical reference, mark it read-only
-- (no DROP; just comment that production data has moved to the normalized schema)

-- Done. All data from staging.flat_sales has been relocated to 2NF tables.
-- Queries should now use public.customers, public.products, public.orders,
-- and public.order_lines instead of staging.flat_sales.