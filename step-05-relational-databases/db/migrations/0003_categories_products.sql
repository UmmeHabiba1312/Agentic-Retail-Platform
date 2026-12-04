-- Categories and products are each stored once. A product points at its
-- category with a composite foreign key that includes org_id.
CREATE TABLE IF NOT EXISTS public.categories (
  org_id text NOT NULL,
  category_id text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name),
  CHECK (name <> '')
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id text NOT NULL,
  product_id text NOT NULL,
  category_id text NOT NULL,
  name text NOT NULL,
  catalog_price numeric(10, 2) NOT NULL CHECK (catalog_price > 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
    ON DELETE RESTRICT,
  CHECK (name <> '')
);

INSERT INTO public.categories (org_id, category_id, name) VALUES
  ('demo-stockroom', 'cat-accessories', 'Accessories'),
  ('demo-stockroom', 'cat-stationery', 'Stationery')
ON CONFLICT DO NOTHING;

INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price) VALUES
  ('demo-stockroom', 'p-wireless-mouse', 'cat-accessories', 'Wireless Mouse', 29.99),
  ('demo-stockroom', 'p-usb-c-hub', 'cat-accessories', 'USB-C Hub', 39.99),
  ('demo-stockroom', 'p-recycled-notebook', 'cat-stationery', 'Recycled Notebook', 6.50),
  ('demo-stockroom', 'p-desk-lamp', 'cat-accessories', 'Desk Lamp', 45.00),
  ('demo-stockroom', 'p-monitor-stand', 'cat-accessories', 'Monitor Stand', 32.00),
  ('demo-stockroom', 'p-cable-kit', 'cat-accessories', 'Cable Kit', 12.00)
ON CONFLICT DO NOTHING;
