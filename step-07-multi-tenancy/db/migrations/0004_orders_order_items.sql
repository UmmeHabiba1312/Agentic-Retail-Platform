-- Orders point at one customer. Order items point at one order and one product.
-- unit_price is copied onto each line on purpose: the sale price must not change
-- when the catalog price changes.
CREATE TABLE IF NOT EXISTS public.orders (
  org_id text NOT NULL,
  order_id text NOT NULL,
  customer_id text NOT NULL,
  order_date date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
    ON DELETE RESTRICT,
  CHECK (order_date >= DATE '2025-01-01')
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  line_total numeric(12, 2) NOT NULL CHECK (line_total >= 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id)
    ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id)
    REFERENCES public.products (org_id, product_id)
    ON DELETE RESTRICT,
  CHECK (line_total = quantity * unit_price)
);

INSERT INTO public.orders (org_id, order_id, customer_id, order_date) VALUES
  ('demo-stockroom', 'o-2025-01', 'c-karachi-foods', '2025-01-12'),
  ('demo-stockroom', 'o-2025-02', 'c-lahore-supplies', '2025-02-08'),
  ('demo-stockroom', 'o-2025-03', 'c-islamabad-retail', '2025-03-15'),
  ('demo-stockroom', 'o-2025-04', 'c-karachi-foods', '2025-04-03'),
  ('demo-stockroom', 'o-2025-05', 'c-lahore-supplies', '2025-05-21'),
  ('demo-stockroom', 'o-2025-06', 'c-islamabad-retail', '2025-06-10'),
  ('demo-stockroom', 'o-2025-07', 'c-karachi-foods', '2025-07-19'),
  ('demo-stockroom', 'o-2025-08', 'c-lahore-supplies', '2025-08-05'),
  ('demo-stockroom', 'o-2025-09', 'c-islamabad-retail', '2025-09-14'),
  ('demo-stockroom', 'o-2025-10', 'c-karachi-foods', '2025-10-02'),
  ('demo-stockroom', 'o-2025-11', 'c-lahore-supplies', '2025-11-11'),
  ('demo-stockroom', 'o-2025-12', 'c-islamabad-retail', '2025-12-09')
ON CONFLICT DO NOTHING;

INSERT INTO public.order_items (
  org_id, order_id, line_number, product_id, quantity, unit_price, line_total
) VALUES
  ('demo-stockroom', 'o-2025-01', 1, 'p-wireless-mouse', 2, 28.00, 56.00),
  ('demo-stockroom', 'o-2025-01', 2, 'p-usb-c-hub', 2, 20.00, 40.00),
  ('demo-stockroom', 'o-2025-02', 1, 'p-recycled-notebook', 20, 6.50, 130.00),
  ('demo-stockroom', 'o-2025-03', 1, 'p-desk-lamp', 3, 45.00, 135.00),
  ('demo-stockroom', 'o-2025-04', 1, 'p-monitor-stand', 2, 32.00, 64.00),
  ('demo-stockroom', 'o-2025-05', 1, 'p-cable-kit', 10, 12.00, 120.00),
  ('demo-stockroom', 'o-2025-06', 1, 'p-wireless-mouse', 5, 29.00, 145.00),
  ('demo-stockroom', 'o-2025-07', 1, 'p-recycled-notebook', 20, 6.50, 130.00),
  ('demo-stockroom', 'o-2025-07', 2, 'p-cable-kit', 15, 12.00, 180.00),
  ('demo-stockroom', 'o-2025-08', 1, 'p-desk-lamp', 4, 45.00, 180.00),
  ('demo-stockroom', 'o-2025-09', 1, 'p-monitor-stand', 3, 32.00, 96.00),
  ('demo-stockroom', 'o-2025-10', 1, 'p-usb-c-hub', 6, 20.00, 120.00),
  ('demo-stockroom', 'o-2025-11', 1, 'p-wireless-mouse', 8, 28.00, 224.00),
  ('demo-stockroom', 'o-2025-12', 1, 'p-cable-kit', 12, 12.00, 144.00)
ON CONFLICT DO NOTHING;
