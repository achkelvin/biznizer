import { demoRecordSale } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type SaleLine = {
  productId: string;
  quantity: number;
  unitPrice: number;
};

export type SalePayload = {
  saleId: string;
  total: number;
  paymentMethod: "cash" | "card" | "other";
  items: SaleLine[];
  /** Who bought, when a customer was chosen. Optional so sales queued before this still sync. */
  customerId?: string | null;
  /** Amount taken off the items' total (USD), e.g. a member discount. total = items - discount. */
  discount?: number;
};

/** One row in the POS cart. Bundle rows share a bundleKey so they are shown and removed together. */
export type CartLine = {
  key: string;
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  bundleKey?: string;
  bundleName?: string;
};

const roundCents = (value: number) => Math.round(value * 100) / 100;

/** Money totals for a cart: items, discount for the chosen customer, and what is paid. */
export function cartTotals(lines: CartLine[], discountPct = 0) {
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
  const discount = Math.min(subtotal, roundCents((subtotal * discountPct) / 100));
  return { subtotal, discount, total: subtotal - discount };
}

export type PaymentMethod = SalePayload["paymentMethod"];

export function toSalePayload(saleId: string, lines: CartLine[], paymentMethod: PaymentMethod, customer?: { id: string; discountPct: number } | null): SalePayload {
  // The same product at the same price becomes one item with a quantity. A product sold both
  // alone and inside a bundle stays as two items, because the prices differ.
  const items = new Map<string, SaleLine>();
  for (const line of lines) {
    const key = `${line.productId}@${line.unitPrice}`;
    const existing = items.get(key);
    items.set(key, { productId: line.productId, unitPrice: line.unitPrice, quantity: (existing?.quantity ?? 0) + line.quantity });
  }
  const { discount, total } = cartTotals(lines, customer?.discountPct ?? 0);
  return { saleId, total, paymentMethod, items: Array.from(items.values()), customerId: customer?.id ?? null, discount };
}

export async function recordSale(payload: SalePayload) {
  if (isAuthDisabled()) return demoRecordSale(payload);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before recording sales.");

  const { error } = await createClient().rpc("record_sale", {
    target_sale_id: payload.saleId,
    target_store_id: storeId,
    target_total: payload.total,
    target_payment_method: payload.paymentMethod,
    target_items: payload.items.map((item) => ({
      product_id: item.productId,
      quantity: item.quantity,
      unit_price: item.unitPrice,
    })),
    target_customer_id: payload.customerId ?? null,
    target_discount: payload.discount ?? 0,
  });

  if (error) throw error;
}
