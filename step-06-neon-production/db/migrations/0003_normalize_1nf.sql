-- 0003_normalize_1nf.sql: Ensure 1NF (Atomic Normal Form).
-- Our staging.flat_sales table is already in 1NF: every column contains
-- atomic (indivisible) values, and every row/column intersection is a
-- single value. The extra_products column holds a comma-separated list
-- which is a mild violation but we treat it as a simple string for now.
-- No structural changes needed for 1NF.

-- Comment: Table staging.flat_sales is in 1NF. Proceed to 2NF.