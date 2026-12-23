-- 0002_staging_flat_sales.sql: Create the flat_sales table for anomaly demonstration.
-- This table intentionally repeats customer facts (name, email, city) on every row
-- alongside product facts, to demonstrate UPDATE, INSERT, and DELETE anomalies
-- that arise when business data is not properly normalized.
--
-- The table represents ~1 year of sales data (March 2024 through May 2025),
-- with one row per order line. Some rows contain multiple products in the
-- extra_products column to further demonstrate anomalies.
--
-- Purpose of this step: run the migration, then execute SELECT queries that
-- reveal update/insert/delete anomalies before normalizing into 1NF/2NF/3NF.
--
-- Run: npx ts-node scripts/run-migrations.ts
--      or manually: psql DATABASE_URL < 0002_staging_flat_sales.sql

-- Drop table if running re-migrations (idempotent for development only):
DROP TABLE IF EXISTS staging.flat_sales;

-- Create the flat_sales table — intentionally denormalized design
CREATE TABLE staging.flat_sales (
  order_id       VARCHAR(20) NOT NULL,
  line_number    INTEGER     NOT NULL,
  order_date     DATE        NOT NULL,
  customer_name  VARCHAR(100) NOT NULL,
  customer_email VARCHAR(100) NOT NULL,
  customer_city  VARCHAR(50)  NOT NULL,
  product_name   VARCHAR(100) NOT NULL,
  product_category VARCHAR(50)  NOT NULL,
  product_price  NUMERIC(10,2) NOT NULL,
  quantity       INTEGER     NOT NULL DEFAULT 1,
  extra_products TEXT,  -- comma-separated additional products on select rows
  PRIMARY KEY (order_id, line_number)
);

-- Insert ~1 year of realistic sales data (March 2024 – May 2025).
-- One row per order line. Customer facts (name, email, city) are repeated
-- on every line of the same order. A few rows have extra_products to
-- demonstrate multi-product-in-one-cell scenarios.

INSERT INTO staging.flat_sales (order_id, line_number, order_date, customer_name, customer_email, customer_city, product_name, product_category, product_price, quantity, extra_products) VALUES
-- ORD-2024-001: Maria Chen — Seattle, 2 line items (line 2 has extra product)
('ORD-2024-001', 1, DATE '2024-03-15', 'Maria Chen', 'maria@coffee.com', 'Seattle', 'Espresso Machine', 'appliances', 299.99, 1, NULL),
('ORD-2024-001', 2, DATE '2024-03-15', 'Maria Chen', 'maria@coffee.com', 'Seattle', 'Coffee Beans 500g', 'groceries', 15.99, 2, 'Coffee Grinder,Sugar'),

-- ORD-2024-002: David Park — Austin, 3 line items (laptop + accessories)
('ORD-2024-002', 1, DATE '2024-06-22', 'David Park', 'david@tech.com', 'Austin', 'Laptop Pro', 'electronics', 1599.99, 1, NULL),
('ORD-2024-002', 2, DATE '2024-06-22', 'David Park', 'david@tech.com', 'Austin', 'Wireless Mouse', 'electronics', 49.99, 1, NULL),
('ORD-2024-002', 3, DATE '2024-06-22', 'David Park', 'david@tech.com', 'Austin', 'Laptop Bag', 'accessories', 39.99, 1, NULL),

-- ORD-2024-003: Maria Chen — Seattle (repeat customer), 2 line items
('ORD-2024-003', 1, DATE '2024-09-10', 'Maria Chen', 'maria@coffee.com', 'Seattle', 'Espresso Machine', 'appliances', 299.99, 1, NULL),
('ORD-2024-003', 2, DATE '2024-09-10', 'Maria Chen', 'maria@coffee.com', 'Seattle', 'Milk', 'groceries', 3.49, 1, NULL),

-- ORD-2024-004: Sarah Johnson — Portland, 1 line item
('ORD-2024-004', 1, DATE '2024-12-05', 'Sarah Johnson', 'sarah@design.com', 'Portland', 'Graphics Tablet', 'accessories', 249.99, 1, NULL),

-- ORD-2024-005: David Park — Austin, 2 line items (line 2 has extra product)
('ORD-2024-005', 1, DATE '2025-02-14', 'David Park', 'david@tech.com', 'Austin', 'Keyboard', 'electronics', 79.99, 1, NULL),
('ORD-2024-005', 2, DATE '2025-02-14', 'David Park', 'david@tech.com', 'Austin', 'Mouse Pad', 'accessories', 12.99, 2, 'External Hard Drive'),

-- ORD-2024-006: Sarah Johnson — Portland, 2 line items
('ORD-2024-006', 1, DATE '2025-05-20', 'Sarah Johnson', 'sarah@design.com', 'Portland', 'Pen Set', 'stationery', 19.99, 1, NULL),
('ORD-2024-006', 2, DATE '2025-05-20', 'Sarah Johnson', 'sarah@design.com', 'Portland', 'Notebook', 'stationery', 5.99, 3, NULL);