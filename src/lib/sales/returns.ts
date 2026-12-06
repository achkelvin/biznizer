// Returns and refunds: goods taken back from a sale and the money given back.
//
// A return never changes the sale it came from. It is a record of its own (RET-0001 ...) that
// puts the goods back on the shelf (unless they are damaged), takes back the loyalty points and
// partner commission they earned, and pays money back. Reports, the books and the till subtract
// it on the day it was made. Only owners and managers can take goods back.

import { demoGetRefundTotals, demoGetReturnsInRange, demoGetSaleReturns, demoReturnSale } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { SaleDetail } from "@/lib/sales/history";
import type { PaymentMethod } from "@/lib/sales/repository";
import { createClient } from "@/lib/supabase/client";

export type SaleReturnItem = {
  productId: string;
  productName: string;
  quantity: number;
  /** The average price paid for the product on the sale. */
  unitPrice: number;
  /** The product's cost when it was sold. */
  unitCost: number;
};

export type SaleReturn = {
  id: string;
  saleId: string;
  /** RET-0001, RET-0002 ... */
  number: string;
  /** The goods at the price paid on the sale, before the sale's discount and tax. */
  goodsValue: number;
  /** The money given back. */
  refund: number;
  refundMethod: PaymentMethod;
  /** The PPN inside the refund, which comes back off the tax owed. */
  taxBack: number;
  /** Whether the goods went back on the shelf. False: damaged, written off. */
  restock: boolean;
  reason: string;
  /** Loyalty points taken back from the customer. */
  pointsBack: number;
  /** Partner commission taken back. */
  commissionBack: number;
  /** The shop the sale was made at. Null is the main shop. */
  locationId: string | null;
  /** The shift whose till paid a cash refund. */
  shiftId: string | null;
  createdAt: string;
  items: SaleReturnItem[];
};

export type ReturnInput = {
  saleId: string;
  items: Array<{ productId: string; quantity: number }>;
  refund: number;
  refundMethod: PaymentMethod;
  restock: boolean;
  reason: string;
};

const roundMoney = (value: number) => Math.round(value * 100) / 100;

/** What the sale's lines add up to at the prices paid, before the sale's discount and tax. */
const itemsTotalOf = (sale: SaleDetail) => sale.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);

/** Each product on the sale with how many were sold, returned already and can still come back. */
export function returnableItems(sale: SaleDetail, returns: SaleReturn[]) {
  const rows = new Map<string, { productId: string; productName: string; sold: number; returned: number; left: number; unitPrice: number; value: number }>();
  for (const item of sale.items) {
    const row = rows.get(item.productId) ?? { productId: item.productId, productName: item.productName, sold: 0, returned: 0, left: 0, unitPrice: 0, value: 0 };
    row.sold += item.quantity;
    row.value += item.quantity * item.unitPrice;
    rows.set(item.productId, row);
  }
  for (const saleReturn of returns) {
    for (const item of saleReturn.items) {
      const row = rows.get(item.productId);
      if (row) row.returned += item.quantity;
    }
  }
  return Array.from(rows.values()).map((row) => ({ ...row, unitPrice: row.sold > 0 ? roundMoney(row.value / row.sold) : 0, left: Math.max(0, row.sold - row.returned) }));
}

/** The money still available to give back: what was paid, less earlier refunds. */
export function refundLeft(sale: SaleDetail, returns: SaleReturn[]) {
  const paid = sale.paidAmount ?? sale.total;
  return Math.max(0, roundMoney(paid - returns.reduce((sum, saleReturn) => sum + saleReturn.refund, 0)));
}

/**
 * The money to give back for goods worth `goodsValue` at the sale's prices: their share of what
 * the customer paid for the goods (after the sale's discount, with its tax and rounding, without
 * the delivery fee), and never more than is left to give back.
 */
export function suggestedRefund(sale: SaleDetail, goodsValue: number, returns: SaleReturn[]) {
  const itemsTotal = itemsTotalOf(sale);
  if (itemsTotal <= 0 || goodsValue <= 0) return 0;
  const paidForGoods = sale.total - (sale.deliveryFee ?? 0);
  return Math.max(0, Math.min(Math.round((goodsValue * paidForGoods) / itemsTotal), refundLeft(sale, returns)));
}

/** The PPN inside a refund: the sale's share of tax in what was paid for the goods. Same rule as return_sale. */
export function taxInRefund(sale: Pick<SaleDetail, "total" | "tax" | "deliveryFee">, refund: number) {
  const tax = sale.tax ?? 0;
  const paidForGoods = sale.total - (sale.deliveryFee ?? 0);
  if (tax <= 0 || paidForGoods <= 0) return 0;
  return Math.min(roundMoney((refund * tax) / paidForGoods), roundMoney(refund));
}

type ReturnRow = {
  id: string;
  sale_id: string;
  number: string;
  goods_value: number | string;
  refund: number | string;
  refund_method: PaymentMethod;
  tax_back: number | string;
  restock: boolean;
  reason: string;
  points_back: number;
  commission_back: number | string;
  location_id: string | null;
  shift_id: string | null;
  created_at: string;
  sale_return_items: Array<{ product_id: string; quantity: number; unit_price: number | string; unit_cost: number | string }>;
};

const RETURN_SELECT = "id, sale_id, number, goods_value, refund, refund_method, tax_back, restock, reason, points_back, commission_back, location_id, shift_id, created_at, sale_return_items(product_id, quantity, unit_price, unit_cost)";
const PAGE_SIZE = 1000;
const ID_CHUNK = 200;

async function fromRows(rows: ReturnRow[]): Promise<SaleReturn[]> {
  const productIds = Array.from(new Set(rows.flatMap((row) => row.sale_return_items.map((item) => item.product_id))));
  const names = new Map<string, string>();
  const supabase = createClient();
  for (let start = 0; start < productIds.length; start += ID_CHUNK) {
    const { data, error } = await supabase.from("products").select("id, name").in("id", productIds.slice(start, start + ID_CHUNK));
    if (error) throw error;
    data.forEach((product) => names.set(product.id, product.name));
  }
  return rows.map((row) => ({
    id: row.id,
    saleId: row.sale_id,
    number: row.number,
    goodsValue: Number(row.goods_value),
    refund: Number(row.refund),
    refundMethod: row.refund_method,
    taxBack: Number(row.tax_back ?? 0),
    restock: row.restock,
    reason: row.reason ?? "",
    pointsBack: Number(row.points_back ?? 0),
    commissionBack: Number(row.commission_back ?? 0),
    locationId: row.location_id ?? null,
    shiftId: row.shift_id ?? null,
    createdAt: row.created_at,
    items: row.sale_return_items.map((item) => ({ productId: item.product_id, productName: names.get(item.product_id) ?? "Deleted product", quantity: item.quantity, unitPrice: Number(item.unit_price), unitCost: Number(item.unit_cost ?? 0) })),
  }));
}

/** The returns made on one sale, oldest first. */
export async function getSaleReturns(saleId: string): Promise<SaleReturn[]> {
  if (isAuthDisabled()) return demoGetSaleReturns(saleId);
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("sale_returns").select(RETURN_SELECT).eq("store_id", storeId).eq("sale_id", saleId).order("created_at");
  if (error) throw error;
  return fromRows(data as ReturnRow[]);
}

/** For a list of sales: how much was given back on each one that had a return (sale id -> refunds). */
export async function getRefundTotals(saleIds: string[]): Promise<Record<string, number>> {
  if (saleIds.length === 0) return {};
  if (isAuthDisabled()) return demoGetRefundTotals(saleIds);
  const storeId = getStoreId();
  if (!storeId) return {};
  const totals: Record<string, number> = {};
  for (let start = 0; start < saleIds.length; start += ID_CHUNK) {
    const { data, error } = await createClient().from("sale_returns").select("sale_id, refund").eq("store_id", storeId).in("sale_id", saleIds.slice(start, start + ID_CHUNK));
    if (error) throw error;
    for (const row of data) totals[row.sale_id] = (totals[row.sale_id] ?? 0) + Number(row.refund);
  }
  return totals;
}

/** Every return made from `from` up to (not including) `to`, for reports and the books. */
export async function getReturnsInRange(from: Date, to: Date): Promise<SaleReturn[]> {
  if (isAuthDisabled()) return demoGetReturnsInRange(from, to);
  const storeId = getStoreId();
  if (!storeId) return [];
  const rows: ReturnRow[] = [];
  for (let page = 0; ; page += 1) {
    const { data, error } = await createClient()
      .from("sale_returns")
      .select(RETURN_SELECT)
      .eq("store_id", storeId)
      .gte("created_at", from.toISOString())
      .lt("created_at", to.toISOString())
      .order("created_at", { ascending: false })
      .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data as ReturnRow[]));
    if (data.length < PAGE_SIZE) break;
  }
  return fromRows(rows);
}

/** Takes goods back from a sale. Returns the new return's number (RET-0001 ...). */
export async function returnSale(input: ReturnInput, returnId: string = crypto.randomUUID()): Promise<string> {
  const items = input.items.filter((item) => item.quantity > 0);
  if (items.length === 0) throw new Error("Choose at least one item to take back.");
  if (items.some((item) => !Number.isInteger(item.quantity))) throw new Error("Quantities must be whole numbers.");
  if (!(input.refund >= 0)) throw new Error("The refund cannot be negative.");
  const cleaned = { ...input, items, refund: roundMoney(input.refund), reason: input.reason.trim() };
  if (isAuthDisabled()) return demoReturnSale(returnId, cleaned);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before taking goods back.");
  const { data, error } = await createClient().rpc("return_sale", {
    target_store_id: storeId,
    target_return_id: returnId,
    target_sale_id: cleaned.saleId,
    target_items: cleaned.items.map((item) => ({ product_id: item.productId, quantity: item.quantity })),
    target_refund: cleaned.refund,
    target_refund_method: cleaned.refundMethod,
    target_restock: cleaned.restock,
    target_reason: cleaned.reason,
  });
  if (error) throw error;
  return String(data);
}
