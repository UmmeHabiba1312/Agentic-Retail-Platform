-- 1NF/2NF/3NF: the customer is now one row. Every row is owned by a company,
-- and the primary key includes org_id so two companies can use the same ids.
CREATE TABLE IF NOT EXISTS public.customers (
  org_id text NOT NULL,
  customer_id text NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  city text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email),
  CHECK (name <> ''),
  CHECK (email <> ''),
  CHECK (city <> '')
);

INSERT INTO public.customers (org_id, customer_id, name, email, city) VALUES
  ('demo-stockroom', 'c-karachi-foods', 'Karachi Foods', 'ali@karachifoods.example', 'Karachi'),
  ('demo-stockroom', 'c-lahore-supplies', 'Lahore Supplies', 'sana@lahoresupplies.example', 'Lahore'),
  ('demo-stockroom', 'c-islamabad-retail', 'Islamabad Retail', 'omar@islamabadretail.example', 'Islamabad')
ON CONFLICT DO NOTHING;
