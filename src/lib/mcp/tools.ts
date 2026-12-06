import { z } from "zod";

import { demoProducts } from "@/lib/catalog/demo-products";

// What an AI assistant connected through /api/mcp can ask the shop. Every tool only reads:
// none of them changes anything. The answers come from mcp_query() in the database
// (supabase/migrations/20261205000500_mcp_access.sql), which checks the key on every call.

export type McpToolName = "shop_overview" | "sales_summary" | "list_products" | "recent_sales" | "find_customers" | "online_orders" | "money_owed";

const date = z.iso.date({ error: "Use a date like 2026-12-31" });
const limit = (most: number) => z.number().int().min(1).max(most);

/** Checks the arguments before they go to the database (which checks them again). */
export const TOOL_ARGS = {
  shop_overview: z.object({}),
  sales_summary: z.object({ from: date.optional(), to: date.optional() }),
  list_products: z.object({
    search: z.string().max(100).optional(),
    low_stock_only: z.boolean().optional(),
    include_inactive: z.boolean().optional(),
    limit: limit(100).optional(),
  }),
  recent_sales: z.object({ limit: limit(50).optional() }),
  find_customers: z.object({ search: z.string().max(100).optional(), limit: limit(20).optional() }),
  online_orders: z.object({ status: z.enum(["open", "new", "accepted", "completed", "cancelled", "all"]).optional(), limit: limit(50).optional() }),
  money_owed: z.object({}),
} satisfies Record<McpToolName, z.ZodType>;

export function isToolName(name: unknown): name is McpToolName {
  return typeof name === "string" && Object.hasOwn(TOOL_ARGS, name);
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const NO_ARGUMENTS = { type: "object", properties: {}, additionalProperties: false };

/** The tool list sent to the assistant (tools/list). The descriptions are what it reads to pick one. */
export const MCP_TOOLS = [
  {
    name: "shop_overview",
    title: "Shop overview",
    description:
      "Start here. Today's and this month's sales, revenue, gross profit and refunds; how many products are low or out of stock and what the stock is worth; online orders waiting; what customers owe the shop and what the shop owes suppliers.",
    inputSchema: NO_ARGUMENTS,
    annotations: READ_ONLY,
  },
  {
    name: "sales_summary",
    title: "Sales summary",
    description:
      "Sales figures for a range of days, at most 366: number of sales, units, takings, revenue, tax, delivery fees, returns and refunds, cost of goods and gross profit, plus revenue by payment method, the 10 best-selling products and revenue per day. Leave out the dates for this month so far.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", format: "date", description: "First day, as YYYY-MM-DD. Defaults to the 1st of this month." },
        to: { type: "string", format: "date", description: "Last day (included), as YYYY-MM-DD. Defaults to today." },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_products",
    title: "Products and stock",
    description: "Products with their price, cost, stock and category. Search by part of a name, SKU, barcode or category, or list only those low on stock (5 or fewer).",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", maxLength: 100, description: "Part of a product name, SKU, barcode or category." },
        low_stock_only: { type: "boolean", description: "Only products with 5 or fewer in stock." },
        include_inactive: { type: "boolean", description: "Also list products that are switched off." },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "recent_sales",
    title: "Recent sales",
    description: "The latest sales, newest first: when, total, tax, discount, how it was paid, the customer, what is still owed, and the items.",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 50, default: 20 } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "find_customers",
    title: "Find customers",
    description:
      "Customers with their phone number, tier, points, stamps, visits, total spent, what they still owe and their last visit. Search by part of a name or a phone number (any format). With no search, lists the best customers by spending.",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", maxLength: 100, description: "Part of a name, or a phone number such as 0812..." },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "online_orders",
    title: "Online orders",
    description: "Orders from the online shop with the customer's contact details, pickup or delivery, the items and totals. By default only open ones (new or accepted).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "new", "accepted", "completed", "cancelled", "all"], default: "open" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "money_owed",
    title: "Money owed",
    description: "Who owes the shop money (customers with unpaid sales, biggest first, with the earliest due date) and the supplier bills the shop still has to pay, marking what is overdue.",
    inputSchema: NO_ARGUMENTS,
    annotations: READ_ONLY,
  },
] satisfies { name: McpToolName; title: string; description: string; inputSchema: object; annotations: object }[];

/** Read by the assistant when it connects. */
export function serverInstructions(shop: string, timeZone: string) {
  return [
    `Biznizer is the shop system of ${shop}. These tools read the shop's own records; none of them can change anything.`,
    `Amounts are Indonesian rupiah (IDR). Days and times follow the shop's clock (${timeZone}).`,
    "Revenue means sales after discounts and returns, without tax (PPN) and delivery fees. Takings is the money taken, tax and delivery included.",
    "Start with shop_overview, then use sales_summary for a range of days.",
    "Customer names, phone numbers and addresses are personal data: use them only to help the owner run the shop.",
  ].join("\n");
}

// ---------- Demo mode ----------
// With NEXT_PUBLIC_AUTH_DISABLED=true the shop's data lives in the browser (IndexedDB), where
// the server cannot read it. The endpoint then answers with these samples so the connection
// itself can still be tried.

export const DEMO_NOTE = "Demo mode: this copy of Biznizer keeps its data in the browser, so the assistant sees sample products only. Connect to a copy that uses Supabase for the shop's real figures.";

function jakartaNow() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return { day: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}` };
}

const NO_SALES = { sales: 0, units_sold: 0, takings: 0, revenue: 0, tax: 0, delivery_fees: 0, returns: 0, refunds: 0, cost_of_goods: 0, gross_profit: 0, still_owed_on_these_sales: 0 };

export function demoToolResult<T extends McpToolName>(tool: T, args: z.infer<(typeof TOOL_ARGS)[T]>): Record<string, unknown> {
  const now = jakartaNow();
  const base = { demo: true, note: DEMO_NOTE };
  if (tool === "shop_overview") {
    return {
      ...base,
      shop: "Demo shop",
      currency: "IDR",
      time_zone: "Asia/Jakarta",
      local_time: `${now.day} ${now.time}`,
      today: NO_SALES,
      this_month: NO_SALES,
      products: {
        active: demoProducts.length,
        out_of_stock: demoProducts.filter((product) => product.stock <= 0).length,
        low_stock: demoProducts.filter((product) => product.stock > 0 && product.stock <= 5).length,
        stock_value_at_cost: demoProducts.reduce((sum, product) => sum + Math.max(product.stock, 0) * (product.cost ?? 0), 0),
        stock_value_at_price: demoProducts.reduce((sum, product) => sum + Math.max(product.stock, 0) * product.price, 0),
      },
      online_orders_waiting: 0,
      customers_owe: 0,
      shop_owes_suppliers: 0,
    };
  }
  if (tool === "sales_summary") {
    const range = args as z.infer<typeof TOOL_ARGS.sales_summary>;
    return { ...base, from: range.from ?? `${now.day.slice(0, 8)}01`, to: range.to ?? now.day, currency: "IDR", ...NO_SALES, by_payment_method: [], top_products: [], by_day: [] };
  }
  if (tool === "list_products") {
    const query = args as z.infer<typeof TOOL_ARGS.list_products>;
    const search = (query.search ?? "").trim().toLowerCase();
    const matched = demoProducts
      .filter((product) => !search || [product.name, product.sku ?? "", product.category ?? ""].some((value) => value.toLowerCase().includes(search)))
      .filter((product) => !query.low_stock_only || product.stock <= 5)
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      ...base,
      matched: matched.length,
      low_stock_means: "5 or fewer in stock",
      products: matched.slice(0, query.limit ?? 50).map((product) => ({ name: product.name, sku: product.sku ?? null, category: product.category ?? null, price: product.price, cost: product.cost ?? null, stock: product.stock, active: true, sells_online: false })),
    };
  }
  if (tool === "recent_sales") return { ...base, sales: [] };
  if (tool === "find_customers") return { ...base, matched: 0, customers: [] };
  if (tool === "online_orders") return { ...base, status: (args as z.infer<typeof TOOL_ARGS.online_orders>).status ?? "open", matched: 0, orders: [] };
  return { ...base, currency: "IDR", today: now.day, customers_owe_total: 0, customers_owing: [], shop_owes_total: 0, bills_to_pay: [] };
}
