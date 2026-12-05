export const QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "category_mix",
  "average_order_value",
  "orders_per_month",
  "units_per_product",
  "customer_cities",
  "catalog_vs_sale_price",
  "recent_orders",
] as const;

export type BusinessQuestion = (typeof QUESTIONS)[number];

export type QuestionSpec = {
  title: string;
  description: string;
  sql: string;
};

// Every query is fixed, parameterized and scoped to the signed-in company.
// The model chooses a question by name; it never supplies SQL.
export const QUESTION_SPECS: Record<BusinessQuestion, QuestionSpec> = {
  monthly_revenue: {
    title: "Monthly revenue",
    description: "Revenue and order count for each month, sorted by month.",
    sql: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 count(DISTINCT o.order_id)::int AS orders,
                 sum(oi.line_total)::numeric(12, 2) AS revenue
          FROM public.orders o
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY 1
          ORDER BY 1
          LIMIT $2`,
  },
  top_products: {
    title: "Top products",
    description: "Products ranked by revenue, with units sold and category.",
    sql: `SELECT p.product_id,
                 p.name AS product,
                 c.name AS category,
                 sum(oi.quantity)::int AS units,
                 sum(oi.line_total)::numeric(12, 2) AS revenue
          FROM public.order_items oi
          JOIN public.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN public.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1
          GROUP BY p.product_id, p.name, c.name
          ORDER BY revenue DESC
          LIMIT $2`,
  },
  best_customers: {
    title: "Best customers",
    description: "Customers ranked by revenue, with city and order count.",
    sql: `SELECT cu.customer_id,
                 cu.name AS customer,
                 cu.city,
                 count(DISTINCT o.order_id)::int AS orders,
                 sum(oi.line_total)::numeric(12, 2) AS revenue
          FROM public.customers cu
          JOIN public.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1
          GROUP BY cu.customer_id, cu.name, cu.city
          ORDER BY revenue DESC
          LIMIT $2`,
  },
  category_mix: {
    title: "Category mix",
    description: "Revenue and share of revenue by product category.",
    sql: `SELECT c.name AS category,
                 sum(oi.line_total)::numeric(12, 2) AS revenue,
                 round(
                   100.0 * sum(oi.line_total) / sum(sum(oi.line_total)) OVER (),
                   1
                 )::numeric(5, 1) AS revenue_share_pct
          FROM public.order_items oi
          JOIN public.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN public.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1
          GROUP BY c.category_id, c.name
          ORDER BY revenue DESC
          LIMIT $2`,
  },
  average_order_value: {
    title: "Average order value",
    description: "Average revenue per order and the number of orders.",
    sql: `SELECT round(avg(order_total), 2)::numeric(12, 2) AS average_order_value,
                 count(*)::int AS orders
          FROM (
            SELECT o.org_id, o.order_id, sum(oi.line_total) AS order_total
            FROM public.orders o
            JOIN public.order_items oi
              ON oi.org_id = o.org_id AND oi.order_id = o.order_id
            WHERE o.org_id = $1
            GROUP BY o.org_id, o.order_id
          ) totals
          LIMIT $2`,
  },
  orders_per_month: {
    title: "Orders per month",
    description: "Number of orders placed in each month.",
    sql: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 count(*)::int AS orders
          FROM public.orders o
          WHERE o.org_id = $1
          GROUP BY 1
          ORDER BY 1
          LIMIT $2`,
  },
  units_per_product: {
    title: "Units per product",
    description: "Units sold for each product, sorted from most to least.",
    sql: `SELECT p.product_id,
                 p.name AS product,
                 sum(oi.quantity)::int AS units
          FROM public.order_items oi
          JOIN public.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = $1
          GROUP BY p.product_id, p.name
          ORDER BY units DESC
          LIMIT $2`,
  },
  customer_cities: {
    title: "Customer cities",
    description: "The customers in this company and the city stored for each.",
    sql: `SELECT customer_id, name AS customer, city
          FROM public.customers
          WHERE org_id = $1
          ORDER BY name
          LIMIT $2`,
  },
  catalog_vs_sale_price: {
    title: "Catalog vs sale price",
    description:
      "Average sale price beside the current catalog price for each product.",
    sql: `SELECT p.product_id,
                 p.name AS product,
                 p.catalog_price,
                 round(avg(oi.unit_price), 2)::numeric(10, 2) AS average_sale_price,
                 round(avg(oi.unit_price) - p.catalog_price, 2)::numeric(10, 2) AS difference
          FROM public.order_items oi
          JOIN public.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = $1
          GROUP BY p.product_id, p.name, p.catalog_price
          ORDER BY p.name
          LIMIT $2`,
  },
  recent_orders: {
    title: "Recent orders",
    description: "The latest orders with customer, date and order total.",
    sql: `SELECT o.order_id,
                 o.order_date,
                 cu.name AS customer,
                 sum(oi.line_total)::numeric(12, 2) AS order_total
          FROM public.orders o
          JOIN public.customers cu
            ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY o.org_id, o.order_id, o.order_date, cu.name
          ORDER BY o.order_date DESC, o.order_id DESC
          LIMIT $2`,
  },
};

export const DESCRIBE_COLUMNS_SQL = `SELECT table_schema,
                                            table_name,
                                            ordinal_position,
                                            column_name,
                                            data_type,
                                            is_nullable,
                                            column_default
                                     FROM information_schema.columns
                                     WHERE table_schema IN ('public', 'staging')
                                       AND table_name IN (
                                         'customers', 'categories', 'products',
                                         'orders', 'order_items', 'flat_sales'
                                       )
                                     ORDER BY table_schema, table_name, ordinal_position`;

export const DESCRIBE_KEYS_SQL = `SELECT tc.table_schema,
                                         tc.table_name,
                                         tc.constraint_name,
                                         tc.constraint_type,
                                         kcu.column_name,
                                         ccu.table_schema AS foreign_table_schema,
                                         ccu.table_name AS foreign_table_name,
                                         ccu.column_name AS foreign_column_name
                                  FROM information_schema.table_constraints tc
                                  JOIN information_schema.key_column_usage kcu
                                    ON tc.constraint_name = kcu.constraint_name
                                   AND tc.constraint_schema = kcu.constraint_schema
                                   AND tc.table_name = kcu.table_name
                                  LEFT JOIN information_schema.constraint_column_usage ccu
                                    ON tc.constraint_name = ccu.constraint_name
                                   AND tc.constraint_schema = ccu.constraint_schema
                                  WHERE tc.table_schema IN ('public', 'staging')
                                    AND tc.table_name IN (
                                      'customers', 'categories', 'products',
                                      'orders', 'order_items', 'flat_sales'
                                    )
                                    AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
                                  ORDER BY tc.table_schema, tc.table_name, tc.constraint_type, kcu.ordinal_position`;

export const COMPARISON_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
] as const;

export type ComparisonQuestion = (typeof COMPARISON_QUESTIONS)[number];

export const FLAT_QUESTION_SQL: Record<ComparisonQuestion, string> = {
  monthly_revenue: `SELECT to_char(order_date, 'YYYY-MM') AS month,
                           sum(line_total)::numeric(12, 2) AS revenue,
                           count(DISTINCT order_id)::int AS orders
                    FROM staging.flat_sales
                    WHERE org_id = $1
                    GROUP BY 1
                    ORDER BY 1
                    LIMIT $2`,
  top_products: `SELECT product_names AS product,
                        sum(line_total)::numeric(12, 2) AS revenue,
                        sum(quantity)::int AS units
                 FROM staging.flat_sales
                 WHERE org_id = $1
                 GROUP BY product_names
                 ORDER BY revenue DESC
                 LIMIT $2`,
  best_customers: `SELECT customer_name AS customer,
                          max(customer_city) AS city,
                          sum(line_total)::numeric(12, 2) AS revenue,
                          count(DISTINCT order_id)::int AS orders
                   FROM staging.flat_sales
                   WHERE org_id = $1
                   GROUP BY customer_name
                   ORDER BY revenue DESC
                   LIMIT $2`,
};

export const ANOMALIES_SQL = `SELECT
  (SELECT count(*)::int FROM staging.flat_sales
   WHERE org_id = $1 AND product_names LIKE '%,%') AS flat_multi_product_cells,
  (SELECT count(DISTINCT customer_city)::int FROM staging.flat_sales
   WHERE org_id = $1 AND customer_name = 'Karachi Foods') AS flat_city_variants,
  (SELECT count(DISTINCT city)::int FROM public.customers
   WHERE org_id = $1 AND name = 'Karachi Foods') AS normalized_city_variants,
  (SELECT count(DISTINCT unit_price)::int FROM staging.flat_sales
   WHERE org_id = $1 AND product_names = 'Wireless Mouse') AS flat_price_variants,
  (SELECT count(DISTINCT catalog_price)::int FROM public.products
   WHERE org_id = $1 AND name = 'Wireless Mouse') AS normalized_price_variants,
  (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS flat_line_rows,
  (SELECT count(*)::int FROM public.order_items WHERE org_id = $1) AS normalized_line_rows`;

// --- Step 06: production data tools ---------------------------------------

export const LIST_ORDERS_SQL = `SELECT o.org_id,
                                       o.order_id,
                                       o.order_date,
                                       cu.name AS customer,
                                       count(DISTINCT oi.line_number)::int AS line_items,
                                       sum(oi.line_total)::numeric(12, 2) AS order_total
                                FROM public.orders o
                                JOIN public.customers cu
                                  ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
                                JOIN public.order_items oi
                                  ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                                WHERE o.org_id = $1
                                  AND ($2::date IS NULL OR o.order_date >= $2::date)
                                  AND ($3::date IS NULL OR o.order_date <= $3::date)
                                  AND ($4::text IS NULL OR cu.name ILIKE '%' || $4 || '%')
                                  AND ($5::text IS NULL OR EXISTS (
                                    SELECT 1
                                    FROM public.order_items oi2
                                    JOIN public.products p
                                      ON p.org_id = oi2.org_id AND p.product_id = oi2.product_id
                                    WHERE oi2.org_id = o.org_id
                                      AND oi2.order_id = o.order_id
                                      AND p.name ILIKE '%' || $5 || '%'
                                  ))
                                  AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
                                GROUP BY o.org_id, o.order_id, o.order_date, cu.name
                                ORDER BY o.order_date DESC, o.order_id DESC
                                LIMIT $8`;

export const FIND_CUSTOMER_SQL = `SELECT customer_id, name
                                  FROM public.customers
                                  WHERE org_id = $1 AND customer_id = $2`;

export const FIND_PRODUCTS_SQL = `SELECT product_id, name, catalog_price
                                  FROM public.products
                                  WHERE org_id = $1 AND product_id = ANY($2::text[])`;

export const INSERT_ORDER_SQL = `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
                                 VALUES ($1, $2, $3, $4)`;

export const INSERT_ORDER_ITEMS_SQL = `INSERT INTO public.order_items
  (org_id, order_id, line_number, product_id, quantity, unit_price, line_total)
SELECT $1, $2, item.line_number, item.product_id, item.quantity,
       p.catalog_price, item.quantity * p.catalog_price
FROM unnest($3::text[], $4::int[], $5::int[])
  AS item(product_id, quantity, line_number)
JOIN public.products p
  ON p.org_id = $1 AND p.product_id = item.product_id
ORDER BY item.line_number`;

export const GET_ORDER_SQL = `SELECT o.order_id,
                                     o.order_date,
                                     cu.name AS customer,
                                     count(oi.line_number)::int AS line_items,
                                     sum(oi.line_total)::numeric(12, 2) AS order_total
                              FROM public.orders o
                              JOIN public.customers cu
                                ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
                              JOIN public.order_items oi
                                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                              WHERE o.org_id = $1 AND o.order_id = $2
                              GROUP BY o.org_id, o.order_id, o.order_date, cu.name`;

export const SUMMARY_QUESTIONS = {
  month: "monthly_revenue",
  product: "top_products",
  customer: "best_customers",
} as const;

export type SummaryGroupBy = keyof typeof SUMMARY_QUESTIONS;
