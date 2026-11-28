import { demoRecordSale } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export const PAYMENT_METHODS = ["cash", "qris", "transfer", "card", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type SaleLine = {
  productId: string;
  quantity: number;
  unitPrice: number;
};

export type SalePayload = {
  saleId: string;
  /** What the customer pays: items - discount + tax + rounding. */
  total: number;
  paymentMethod: PaymentMethod;
  items: SaleLine[];
  /** Who bought, when a customer was chosen. Optional so sales queued before this still sync. */
  customerId?: string | null;
  /** Amount taken off the items (rupiah): member discount + voucher + stamp card + points. */
  discount?: number;
  /** Loyalty points spent on this sale. Their value is part of `discount`. */
  pointsRedeemed?: number;
  /** Full stamp cards used on this sale. */
  stampCards?: number;
  /** The part of `discount` that came from stamp cards. */
  stampDiscount?: number;
  note?: string;
  voucherCode?: string | null;
  /** The part of `discount` that came from the voucher. */
  voucherDiscount?: number;
  /** PPN added after discounts. */
  tax?: number;
  /** Added (or taken off, if negative) to reach a round total. */
  rounding?: number;
  /** False for "pay later": the sale is recorded and the customer owes the total. Missing means paid. */
  paid?: boolean;
  /** For pay later: when the customer promised to pay, YYYY-MM-DD. */
  dueOn?: string | null;
  /** The partner who brought the sale and earns a commission on it. */
  partnerId?: string | null;
  /** A partner shop paying for goods left with them: that consignment's stock goes down, not the shelf's. */
  consignmentId?: string | null;
  /** The branch whose till made the sale; its stock goes down. Missing or null is the main shop. */
  locationId?: string | null;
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
  /** The promo the price came from, shown in the cart. */
  promoName?: string;
};

/** A sale put aside at the POS to finish later. Kept in this browser only. */
export type HeldSale = {
  id: string;
  label: string;
  createdAt: string;
  cart: CartLine[];
  customerId: string;
  /** The price list the cart was priced at. Missing or "" means normal prices. */
  priceLevelId?: string;
  /** The partner chosen for the sale. Missing or "" means none. */
  partnerId?: string;
};

/** Money is stored in whole rupiah. */
const roundMoney = (value: number) => Math.round(value);

export type CheckoutOptions = {
  /** The customer's member discount, 0 to 100. */
  discountPct?: number;
  voucher?: { kind: "percent" | "fixed"; value: number } | null;
  /** Rupiah value of the stamp cards being used. */
  stampValue?: number;
  /** Rupiah value of the points being spent. */
  pointsValue?: number;
  taxPct?: number;
  /** Round the total to the nearest this many rupiah. 0 means no rounding. */
  roundingStep?: number;
};

/**
 * Money totals for a cart, in this order: items, minus the member discount (a percentage),
 * minus the voucher, minus a stamp card, minus points, plus tax on what is left, then rounding. Discounts can bring
 * the total down to zero but not below. The database checks the same maths when the sale is saved.
 */
export function cartTotals(lines: CartLine[], options: CheckoutOptions = {}) {
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
  const memberDiscount = Math.min(subtotal, roundMoney((subtotal * (options.discountPct ?? 0)) / 100));
  const afterMember = subtotal - memberDiscount;
  const voucher = options.voucher;
  const voucherDiscount = voucher ? Math.min(afterMember, roundMoney(voucher.kind === "percent" ? (afterMember * voucher.value) / 100 : voucher.value)) : 0;
  const stampDiscount = Math.max(0, Math.min(afterMember - voucherDiscount, roundMoney(options.stampValue ?? 0)));
  const pointsDiscount = Math.max(0, Math.min(afterMember - voucherDiscount - stampDiscount, roundMoney(options.pointsValue ?? 0)));
  const discount = memberDiscount + voucherDiscount + stampDiscount + pointsDiscount;
  const taxable = subtotal - discount;
  const tax = roundMoney((taxable * (options.taxPct ?? 0)) / 100);
  const beforeRounding = taxable + tax;
  const step = options.roundingStep ?? 0;
  const rounding = step > 0 ? Math.round(beforeRounding / step) * step - beforeRounding : 0;
  return { subtotal, memberDiscount, voucherDiscount, stampDiscount, pointsDiscount, discount, tax, rounding, total: beforeRounding + rounding };
}

export type SaleOptions = {
  customer?: { id: string; discountPct: number } | null;
  points?: { redeemed: number; pointValue: number };
  /** Full stamp cards used and what one card is worth. Needs a customer. */
  stamps?: { cards: number; reward: number };
  voucher?: { code: string; kind: "percent" | "fixed"; value: number } | null;
  taxPct?: number;
  roundingStep?: number;
  note?: string;
  /** False for pay later. Needs a customer. */
  paid?: boolean;
  dueOn?: string | null;
  partnerId?: string | null;
  consignmentId?: string | null;
  /** "" or missing is the main shop. */
  locationId?: string | null;
};

export function toSalePayload(saleId: string, lines: CartLine[], paymentMethod: PaymentMethod, options: SaleOptions = {}): SalePayload {
  // The same product at the same price becomes one item with a quantity. A product sold both
  // alone and inside a bundle stays as two items, because the prices differ.
  const items = new Map<string, SaleLine>();
  for (const line of lines) {
    const key = `${line.productId}@${line.unitPrice}`;
    const existing = items.get(key);
    items.set(key, { productId: line.productId, unitPrice: line.unitPrice, quantity: (existing?.quantity ?? 0) + line.quantity });
  }
  const customer = options.customer ?? null;
  // Points need a customer; the database checks the balance again when the sale is saved.
  const redeemed = customer ? Math.max(0, Math.floor(options.points?.redeemed ?? 0)) : 0;
  const cards = customer ? Math.max(0, Math.floor(options.stamps?.cards ?? 0)) : 0;
  const totals = cartTotals(lines, {
    discountPct: customer?.discountPct ?? 0,
    voucher: options.voucher ?? null,
    stampValue: cards * (options.stamps?.reward ?? 0),
    pointsValue: redeemed * (options.points?.pointValue ?? 0),
    taxPct: options.taxPct,
    roundingStep: options.roundingStep,
  });
  const paid = customer ? options.paid !== false : true;
  return {
    saleId,
    total: totals.total,
    paymentMethod,
    items: Array.from(items.values()),
    customerId: customer?.id ?? null,
    discount: totals.discount,
    pointsRedeemed: redeemed,
    // A card is only used up when it takes something off.
    stampCards: totals.stampDiscount > 0 ? cards : 0,
    stampDiscount: totals.stampDiscount,
    note: options.note?.trim() ?? "",
    voucherCode: options.voucher && totals.voucherDiscount > 0 ? options.voucher.code : null,
    voucherDiscount: totals.voucherDiscount,
    tax: totals.tax,
    rounding: totals.rounding,
    paid,
    dueOn: paid ? null : options.dueOn || null,
    partnerId: options.partnerId || null,
    consignmentId: options.consignmentId || null,
    locationId: options.locationId || null,
  };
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
    target_points_redeemed: payload.pointsRedeemed ?? 0,
    target_note: payload.note ?? "",
    target_voucher_code: payload.voucherCode ?? null,
    target_voucher_discount: payload.voucherDiscount ?? 0,
    target_tax: payload.tax ?? 0,
    target_rounding: payload.rounding ?? 0,
    target_paid: payload.paid !== false,
    target_due_on: payload.dueOn ?? null,
    // Only sent when a card is used, so other sales call record_sale() exactly as before.
    ...(payload.stampCards ? { target_stamp_cards: payload.stampCards, target_stamp_discount: payload.stampDiscount ?? 0 } : {}),
    ...(payload.partnerId ? { target_partner_id: payload.partnerId } : {}),
    ...(payload.consignmentId ? { target_consignment_id: payload.consignmentId } : {}),
    ...(payload.locationId ? { target_location_id: payload.locationId } : {}),
  });

  if (error) throw error;
}
