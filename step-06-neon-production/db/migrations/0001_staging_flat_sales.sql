-- The messy spreadsheet: one row per order line, with customer and product
-- facts repeated on every row. Two rows put several products in one cell.
CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  id bigserial PRIMARY KEY,
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_names text NOT NULL,
  category text NOT NULL,
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  line_total numeric(12, 2) NOT NULL CHECK (line_total >= 0),
  CHECK (customer_name <> ''),
  CHECK (customer_email <> ''),
  CHECK (customer_city <> ''),
  CHECK (product_names <> ''),
  CHECK (category <> '')
);

INSERT INTO staging.flat_sales (
  org_id, order_id, order_date, customer_name, customer_email, customer_city,
  product_names, category, unit_price, quantity, line_total
) VALUES
  ('demo-stockroom', 'o-2025-01', '2025-01-12', 'Karachi Foods', 'ali@karachifoods.example', 'Karachi City', 'Wireless Mouse, USB-C Hub', 'Accessories', 28.00, 4, 96.00),
  ('demo-stockroom', 'o-2025-02', '2025-02-08', 'Lahore Supplies', 'sana@lahoresupplies.example', 'Lahore', 'Recycled Notebook', 'Stationery', 6.50, 20, 130.00),
  ('demo-stockroom', 'o-2025-03', '2025-03-15', 'Islamabad Retail', 'omar@islamabadretail.example', 'Islamabad', 'Desk Lamp', 'Accessories', 45.00, 3, 135.00),
  ('demo-stockroom', 'o-2025-04', '2025-04-03', 'Karachi Foods', 'ali@karachifoods.example', 'Karachi', 'Monitor Stand', 'Accessories', 32.00, 2, 64.00),
  ('demo-stockroom', 'o-2025-05', '2025-05-21', 'Lahore Supplies', 'sana@lahoresupplies.example', 'Lahore', 'Cable Kit', 'Accessories', 12.00, 10, 120.00),
  ('demo-stockroom', 'o-2025-06', '2025-06-10', 'Islamabad Retail', 'omar@islamabadretail.example', 'Islamabad', 'Wireless Mouse', 'Accessories', 29.00, 5, 145.00),
  ('demo-stockroom', 'o-2025-07', '2025-07-19', 'Karachi Foods', 'ali@karachifoods.example', 'Karachi City', 'Recycled Notebook, Cable Kit', 'Stationery', 10.50, 30, 315.00),
  ('demo-stockroom', 'o-2025-08', '2025-08-05', 'Lahore Supplies', 'sana@lahoresupplies.example', 'Lahore', 'Desk Lamp', 'Accessories', 45.00, 4, 180.00),
  ('demo-stockroom', 'o-2025-09', '2025-09-14', 'Islamabad Retail', 'omar@islamabadretail.example', 'Islamabad', 'Monitor Stand', 'Accessories', 32.00, 3, 96.00),
  ('demo-stockroom', 'o-2025-10', '2025-10-02', 'Karachi Foods', 'ali@karachifoods.example', 'Karachi', 'USB-C Hub', 'Accessories', 20.00, 6, 120.00),
  ('demo-stockroom', 'o-2025-11', '2025-11-11', 'Lahore Supplies', 'sana@lahoresupplies.example', 'Lahore', 'Wireless Mouse', 'Accessories', 28.00, 8, 224.00),
  ('demo-stockroom', 'o-2025-12', '2025-12-09', 'Islamabad Retail', 'omar@islamabadretail.example', 'Islamabad', 'Cable Kit', 'Accessories', 12.00, 12, 144.00);
