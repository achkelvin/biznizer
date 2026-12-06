import { demoGetRecentSales, demoGetSaleDetail, demoGetSalesInRange } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { PaymentMethod } from "@/lib/sales/repository";
import { createClient } from "@/lib/supabase/client";

export type SaleRecord = {
  id: string;
  total: number;
  paymentMethod: PaymentMethod;
  createdAt: string;
  /** Missing on sales made before customers were tracked. */
  customerId?: string | null;
  customerName?: string | null;
  /** Amount taken off the items (rupiah): member discount, voucher, stamp card and points. total is already after it. */
  discount?: number;
  /** Only filled in for a single receipt. */
  customerPhone?: string | null;
  pointsEarned?: number;
  pointsRedeemed?: number;
  /** The part of discount that came from points. */
  pointsDiscount?: number;
  stampsEarned?: number;
  /** Stamps used up: full cards times the stamps a card needs. */
  stampsRedeemed?: number;
  /** The part of discount that came from a stamp card. */
  stampDiscount?: number;
  note?: string;
  voucherCode?: string | null;
  /** The part of discount that came from the voucher. */
  voucherDiscount?: number;
  /** PPN collected. Not revenue: it is passed on to the tax office. */
  tax?: number;
  rounding?: number;
  /** Charged for delivering an online order, on top of the goods. In total, but not sales revenue. */
  deliveryFee?: number;
  /** How much of total has been paid. Missing on older sales, which were all paid at the till. */
  paidAmount?: number;
  /** For pay later: when the customer promised to pay, YYYY-MM-DD. */
  dueOn?: string | null;
  shiftId?: string | null;
  /** The partner who brought the sale, and the commission they earned on it. */
  partnerId?: string | null;
  partnerName?: string | null;
  partnerCommission?: number;
  /** Set when a partner shop paid for consigned goods: that consignment. */
  consignmentId?: string | null;
  /** The branch it was sold at. Null or missing is the main shop. */
  locationId?: string | null;
  /** That branch's name, only filled in for a single receipt. */
  locationName?: string | null;
};

export type SaleDetail = SaleRecord & {
  items: Array<{
    productId: string;
    productName: string;
    quantity: number;
    unitPrice: number;
    /** The product's cost when it was sold. Missing on sales recorded before costs were tracked. */
    unitCost?: number;
  }>;
};

type SaleRow = {
  id: string;
  total: number | string;
  payment_method: PaymentMethod;
  created_at: string;
  customer_id: string | null;
  discount: number | string | null;
  points_earned?: number | null;
  points_redeemed?: number | null;
  points_discount?: number | string | null;
  stamps_earned?: number | null;
  stamps_redeemed?: number | null;
  stamp_discount?: number | string | null;
  note?: string | null;
  voucher_code?: string | null;
  voucher_discount?: number | string | null;
  tax?: number | string | null;
  rounding?: number | string | null;
  delivery_fee?: number | string | null;
  paid_amount?: number | string | null;
  due_on?: string | null;
  shift_id?: string | null;
  partner_id?: string | null;
  partner_commission?: number | string | null;
  consignment_id?: string | null;
  location_id?: string | null;
};

export async function getRecentSales(): Promise<SaleRecord[]> {
  if (isAuthDisabled()) return demoGetRecentSales();
  const storeId = getStoreId();
  if (!storeId) return [];

  const { data, error } = await createClient()
    .from("sales")
    .select("id, total, payment_method, created_at, customer_id, discount, tax, rounding, delivery_fee, note, paid_amount, location_id")
    .eq("store_id", storeId)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) throw error;

  return (data as SaleRow[]).map((sale) => ({
    id: sale.id,
    total: Number(sale.total),
    paymentMethod: sale.payment_method,
    createdAt: sale.created_at,
    customerId: sale.customer_id,
    discount: Number(sale.discount ?? 0),
    tax: Number(sale.tax ?? 0),
    deliveryFee: Number(sale.delivery_fee ?? 0),
    paidAmount: Number(sale.paid_amount ?? sale.total),
    locationId: sale.location_id ?? null,
  }));
}

export async function getSaleDetail(saleId: string): Promise<SaleDetail | null> {
  if (isAuthDisabled()) return demoGetSaleDetail(saleId);
  const storeId = getStoreId();
  if (!storeId) return null;

  const supabase = createClient();
  const { data: sale, error: saleError } = await supabase
    .from("sales")
    .select("id, total, payment_method, created_at, customer_id, discount, points_earned, points_redeemed, points_discount, stamps_earned, stamps_redeemed, stamp_discount, note, voucher_code, voucher_discount, tax, rounding, delivery_fee, paid_amount, due_on, shift_id, partner_id, partner_commission, consignment_id, location_id")
    .eq("store_id", storeId)
    .eq("id", saleId)
    .maybeSingle();

  if (saleError) throw saleError;
  if (!sale) return null;

  const { data: itemRows, error: itemsError } = await supabase
    .from("sale_items")
    .select("product_id, quantity, unit_price, unit_cost")
    .eq("sale_id", saleId);

  if (itemsError) throw itemsError;

  const productIds = (itemRows ?? []).map((item) => item.product_id);
  const { data: products, error: productsError } = productIds.length
    ? await supabase.from("products").select("id, name").in("id", productIds)
    : { data: [], error: null };

  if (productsError) throw productsError;

  const productNames = new Map((products ?? []).map((product) => [product.id, product.name]));
  const typedSale = sale as SaleRow;
  const { data: customerRow } = typedSale.customer_id ? await supabase.from("customers").select("name, phone").eq("id", typedSale.customer_id).maybeSingle() : { data: null };
  const { data: partnerRow } = typedSale.partner_id ? await supabase.from("partners").select("name").eq("id", typedSale.partner_id).maybeSingle() : { data: null };
  const { data: locationRow } = typedSale.location_id ? await supabase.from("locations").select("name").eq("id", typedSale.location_id).maybeSingle() : { data: null };

  return {
    id: typedSale.id,
    total: Number(typedSale.total),
    paymentMethod: typedSale.payment_method,
    createdAt: typedSale.created_at,
    customerId: typedSale.customer_id,
    customerName: customerRow?.name ?? null,
    discount: Number(typedSale.discount ?? 0),
    customerPhone: customerRow?.phone ?? null,
    pointsEarned: Number(typedSale.points_earned ?? 0),
    pointsRedeemed: Number(typedSale.points_redeemed ?? 0),
    pointsDiscount: Number(typedSale.points_discount ?? 0),
    stampsEarned: Number(typedSale.stamps_earned ?? 0),
    stampsRedeemed: Number(typedSale.stamps_redeemed ?? 0),
    stampDiscount: Number(typedSale.stamp_discount ?? 0),
    note: typedSale.note ?? "",
    voucherCode: typedSale.voucher_code ?? null,
    voucherDiscount: Number(typedSale.voucher_discount ?? 0),
    tax: Number(typedSale.tax ?? 0),
    rounding: Number(typedSale.rounding ?? 0),
    deliveryFee: Number(typedSale.delivery_fee ?? 0),
    paidAmount: Number(typedSale.paid_amount ?? typedSale.total),
    dueOn: typedSale.due_on ?? null,
    shiftId: typedSale.shift_id ?? null,
    partnerId: typedSale.partner_id ?? null,
    partnerName: partnerRow?.name ?? null,
    partnerCommission: Number(typedSale.partner_commission ?? 0),
    consignmentId: typedSale.consignment_id ?? null,
    locationId: typedSale.location_id ?? null,
    locationName: locationRow?.name ?? null,
    items: (itemRows ?? []).map((item) => ({
      productId: item.product_id,
      productName: productNames.get(item.product_id) ?? "Deleted product",
      quantity: item.quantity,
      unitPrice: Number(item.unit_price),
      unitCost: Number(item.unit_cost ?? 0),
    })),
  };
}

const PAGE_SIZE = 1000; // Supabase returns at most 1000 rows per request.
const ID_CHUNK = 200; // Keeps the "these sale ids" filter short enough for a URL.

/**
 * Every sale from `from` up to (not including) `to`, each with its items. Used by reports,
 * which need the whole period rather than the latest 50 that getRecentSales returns.
 */
export async function getSalesInRange(from: Date, to: Date): Promise<SaleDetail[]> {
  if (isAuthDisabled()) return demoGetSalesInRange(from, to);
  const storeId = getStoreId();
  if (!storeId) return [];

  const supabase = createClient();
  const sales: SaleRow[] = [];
  for (let page = 0; ; page += 1) {
    const { data, error } = await supabase
      .from("sales")
      .select("id, total, payment_method, created_at, customer_id, discount, tax, rounding, delivery_fee, note, paid_amount, location_id")
      .eq("store_id", storeId)
      .gte("created_at", from.toISOString())
      .lt("created_at", to.toISOString())
      .order("created_at", { ascending: false })
      .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (error) throw error;
    sales.push(...(data as SaleRow[]));
    if (data.length < PAGE_SIZE) break;
  }

  const items: Array<{ sale_id: string; product_id: string; quantity: number; unit_price: number | string; unit_cost: number | string | null }> = [];
  for (let start = 0; start < sales.length; start += ID_CHUNK) {
    const saleIds = sales.slice(start, start + ID_CHUNK).map((sale) => sale.id);
    for (let page = 0; ; page += 1) {
      const { data, error } = await supabase
        .from("sale_items")
        .select("sale_id, product_id, quantity, unit_price, unit_cost")
        .in("sale_id", saleIds)
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
      if (error) throw error;
      items.push(...data);
      if (data.length < PAGE_SIZE) break;
    }
  }

  const productIds = Array.from(new Set(items.map((item) => item.product_id)));
  const productNames = new Map<string, string>();
  for (let start = 0; start < productIds.length; start += ID_CHUNK) {
    const { data, error } = await supabase.from("products").select("id, name").in("id", productIds.slice(start, start + ID_CHUNK));
    if (error) throw error;
    data.forEach((product) => productNames.set(product.id, product.name));
  }

  const itemsBySale = new Map<string, SaleDetail["items"]>();
  for (const item of items) {
    const list = itemsBySale.get(item.sale_id) ?? [];
    list.push({ productId: item.product_id, productName: productNames.get(item.product_id) ?? "Deleted product", quantity: item.quantity, unitPrice: Number(item.unit_price), unitCost: Number(item.unit_cost ?? 0) });
    itemsBySale.set(item.sale_id, list);
  }

  return sales.map((sale) => ({ id: sale.id, total: Number(sale.total), paymentMethod: sale.payment_method, createdAt: sale.created_at, customerId: sale.customer_id, discount: Number(sale.discount ?? 0), tax: Number(sale.tax ?? 0), rounding: Number(sale.rounding ?? 0), deliveryFee: Number(sale.delivery_fee ?? 0), note: sale.note ?? "", paidAmount: Number(sale.paid_amount ?? sale.total), locationId: sale.location_id ?? null, items: itemsBySale.get(sale.id) ?? [] }));
}
