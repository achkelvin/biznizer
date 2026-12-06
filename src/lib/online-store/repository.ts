// Online store (toko online): a public page at /shop/<address> where customers order the
// products the shop puts online, without an account.
//
// Visitors never read tables directly. They go through three database functions that only
// show what the shop chose: get_storefront(), place_online_order() and get_online_order().
// Prices and stock are worked out by the database, not taken from the visitor's browser.
// The shop sees orders on /orders; accepting one records a normal sale (accept_online_order),
// so stock, points, receipts and the books follow. See supabase/migrations/20261128000400.

import {
  demoAcceptOnlineOrder,
  demoGetOnlineListings,
  demoGetOnlineOrders,
  demoGetOnlineSettings,
  demoGetPublicOrder,
  demoGetStorefront,
  demoPlaceOnlineOrder,
  demoSaveOnlineListing,
  demoSaveOnlineSettings,
  demoSetOnlineOrderStatus,
} from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { ProductPromo } from "@/lib/promos/repository";
import type { PaymentMethod } from "@/lib/sales/repository";
import { createClient } from "@/lib/supabase/client";

// ---------- Settings ----------

export type OnlineStoreSettings = {
  enabled: boolean;
  /** The page address: /shop/<slug>. */
  slug: string;
  /** Shown at the top of the page. Empty uses the store's name. */
  displayName: string;
  tagline: string;
  whatsapp: string;
  pickup: boolean;
  delivery: boolean;
  /** Shown at checkout: how to pay, where to pick up, delivery areas. */
  instructions: string;
  /** Added to delivery orders, on top of tax and rounding. 0 means delivery costs nothing. */
  deliveryFee: number;
  /** Delivery is free once the goods come to this much. 0 means it is never free. */
  freeDeliveryFrom: number;
};

export const DEFAULT_ONLINE: OnlineStoreSettings = { enabled: false, slug: "", displayName: "", tagline: "", whatsapp: "", pickup: true, delivery: true, instructions: "", deliveryFee: 0, freeDeliveryFrom: 0 };

/** The most a delivery fee or free-delivery amount can be: 100 million. */
const MAX_DELIVERY_AMOUNT = 100_000_000;

/** Same rule as the database: 3 to 40 lower-case letters, digits and dashes, not starting or ending with a dash. */
export const isValidSlug = (slug: string) => /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug);

/** An address made from a name: "Vinoux Fragrances" becomes "vinoux-fragrances". */
export function slugify(name: string) {
  return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}

export function validateOnlineSettings(settings: OnlineStoreSettings): OnlineStoreSettings {
  const slug = settings.slug.trim().toLowerCase();
  if (!isValidSlug(slug)) throw new Error("The address must be 3 to 40 lower-case letters, numbers or dashes.");
  if (!settings.pickup && !settings.delivery) throw new Error("Offer pickup, delivery or both.");
  const clean = { ...settings, slug, displayName: settings.displayName.trim(), tagline: settings.tagline.trim(), whatsapp: settings.whatsapp.trim(), instructions: settings.instructions.trim() };
  if (clean.displayName.length > 80 || clean.tagline.length > 160 || clean.instructions.length > 1000) throw new Error("The name, tagline or instructions are too long.");
  for (const amount of [settings.deliveryFee, settings.freeDeliveryFrom]) {
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_DELIVERY_AMOUNT) throw new Error("The delivery fee and the free delivery amount must be 0 or more.");
  }
  return { ...clean, deliveryFee: Math.round(settings.deliveryFee), freeDeliveryFrom: Math.round(settings.freeDeliveryFrom) };
}

// ---------- Prices and totals ----------

/**
 * Tax and rounding on the items, then the delivery fee on top, the way the shop will record the sale.
 * Tax and rounding cover the goods only, as accept_online_order() does in Supabase.
 */
export function onlineTotals(itemsTotal: number, taxPct: number, roundingStep: number, deliveryFee = 0) {
  const tax = Math.round((itemsTotal * taxPct) / 100);
  const beforeRounding = itemsTotal + tax;
  const rounding = roundingStep > 0 ? Math.round(beforeRounding / roundingStep) * roundingStep - beforeRounding : 0;
  return { tax, rounding, deliveryFee, total: beforeRounding + rounding + deliveryFee };
}

/** The delivery fee for an order, as place_online_order() works it out: none for pickup, none once the goods reach the free amount. */
export function deliveryFeeFor(itemsTotal: number, fulfilment: Fulfilment, shop: { deliveryFee: number; freeDeliveryFrom: number }) {
  if (fulfilment !== "delivery") return 0;
  if (shop.freeDeliveryFrom > 0 && itemsTotal >= shop.freeDeliveryFrom) return 0;
  return shop.deliveryFee;
}

/** Rupiah for customers, whatever currency the shop's own screens use. */
export const rupiah = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);

/** The phone as digits with 62 in front, as the database keeps it. */
export function normalizePhone(raw: string) {
  const digits = raw.replace(/\D/g, "");
  if (digits.startsWith("0")) return `62${digits.slice(1)}`;
  if (digits.startsWith("8")) return `62${digits}`;
  return digits;
}

// ---------- The storefront ----------

export type StorefrontProduct = {
  id: string;
  name: string;
  category: string | null;
  /** For category promos and offers. */
  categoryId: string | null;
  description: string;
  /** The normal price. */
  price: number;
  /** What it sells for online: the normal price or the best running promo. */
  unitPrice: number;
  promoName: string;
  /** How many the main shop has, up to 20. */
  available: number;
};

export type Storefront = {
  name: string;
  tagline: string;
  whatsapp: string;
  pickup: boolean;
  delivery: boolean;
  instructions: string;
  taxPct: number;
  roundingStep: number;
  deliveryFee: number;
  freeDeliveryFrom: number;
  products: StorefrontProduct[];
  /** Running "buy X get Y" offers, so the basket shows the same free items place_online_order() gives. */
  offers: ProductPromo[];
};

export type Fulfilment = "pickup" | "delivery";

export type OrderInput = {
  name: string;
  phone: string;
  fulfilment: Fulfilment;
  address: string;
  note: string;
  items: Array<{ productId: string; quantity: number }>;
};

/** Checks the visitor sees before sending. The database checks again. */
export function validateOrder(input: OrderInput): OrderInput {
  const name = input.name.trim();
  if (!name) throw new Error("Enter your name.");
  if (name.length > 100) throw new Error("The name is too long.");
  const phone = normalizePhone(input.phone);
  if (phone.length < 9 || phone.length > 15) throw new Error("Enter a WhatsApp number the shop can reach you on.");
  if (input.fulfilment === "delivery" && input.address.trim().length < 5) throw new Error("Enter the delivery address.");
  if (input.address.length > 500 || input.note.length > 500) throw new Error("The address and the note can be at most 500 characters.");
  const items = input.items.filter((item) => item.quantity > 0);
  if (items.length === 0) throw new Error("Your basket is empty.");
  return { ...input, name, address: input.fulfilment === "delivery" ? input.address.trim() : "", note: input.note.trim(), items };
}

type StorefrontRow = {
  name: string; tagline: string; whatsapp: string; pickup: boolean; delivery: boolean; instructions: string; tax_pct: number | string; rounding_step: number | string;
  delivery_fee?: number | string; free_delivery_from?: number | string;
  products: Array<{ id: string; name: string; category: string | null; category_id: string | null; description: string; price: number | string; unit_price: number | string; promo_name: string; available: number }>;
  offers?: Array<{ id: string; name: string; product_id: string | null; category_id: string | null; buy_qty: number; get_qty: number; created_at: string }>;
};

/** The shop's page, or null when no switched-on store has this address. */
export async function getStorefront(slug: string): Promise<Storefront | null> {
  if (isAuthDisabled()) return demoGetStorefront(slug);
  const { data, error } = await createClient().rpc("get_storefront", { target_slug: slug });
  if (error) throw error;
  if (!data) return null;
  const row = data as StorefrontRow;
  return {
    name: row.name, tagline: row.tagline, whatsapp: row.whatsapp, pickup: row.pickup, delivery: row.delivery, instructions: row.instructions,
    taxPct: Number(row.tax_pct), roundingStep: Number(row.rounding_step), deliveryFee: Number(row.delivery_fee ?? 0), freeDeliveryFrom: Number(row.free_delivery_from ?? 0),
    products: row.products.map((product) => ({ id: product.id, name: product.name, category: product.category, categoryId: product.category_id ?? null, description: product.description, price: Number(product.price), unitPrice: Number(product.unit_price), promoName: product.promo_name, available: product.available })),
    offers: (row.offers ?? []).map((offer) => ({ id: offer.id, productId: offer.product_id, categoryId: offer.category_id, name: offer.name, kind: "buy_get" as const, value: 0, buyQty: offer.buy_qty, getQty: offer.get_qty, startsOn: null, endsOn: null, startsAt: null, endsAt: null, weekdays: null, active: true, createdAt: offer.created_at })),
  };
}

/** Sends the order. The same orderId sent twice makes one order. Returns its number (WEB-0001). */
export async function placeOnlineOrder(slug: string, orderId: string, input: OrderInput): Promise<string> {
  const values = validateOrder(input);
  if (isAuthDisabled()) return demoPlaceOnlineOrder(slug, orderId, values);
  const { data, error } = await createClient().rpc("place_online_order", {
    target_slug: slug,
    target_order_id: orderId,
    target_name: values.name,
    target_phone: values.phone,
    target_fulfilment: values.fulfilment,
    target_address: values.address,
    target_note: values.note,
    target_items: values.items.map((item) => ({ product_id: item.productId, quantity: item.quantity })),
  });
  if (error) throw error;
  return String(data);
}

export type OnlineOrderStatus = "new" | "accepted" | "completed" | "cancelled";

/** What the visitor sees about their order: no phone or address. */
export type PublicOrder = {
  number: string;
  status: OnlineOrderStatus;
  customerName: string;
  fulfilment: Fulfilment;
  itemsTotal: number;
  /** Fixed when the order was placed. */
  deliveryFee: number;
  cancelReason: string;
  createdAt: string;
  shopName: string;
  slug: string;
  whatsapp: string;
  instructions: string;
  taxPct: number;
  roundingStep: number;
  items: Array<{ name: string; quantity: number; unitPrice: number; promoName: string }>;
};

export async function getPublicOrder(orderId: string): Promise<PublicOrder | null> {
  if (isAuthDisabled()) return demoGetPublicOrder(orderId);
  const { data, error } = await createClient().rpc("get_online_order", { target_order_id: orderId });
  if (error) throw error;
  if (!data) return null;
  const row = data as { number: string; status: OnlineOrderStatus; customer_name: string; fulfilment: Fulfilment; items_total: number | string; delivery_fee?: number | string; cancel_reason: string; created_at: string; shop_name: string; slug: string | null; whatsapp: string | null; instructions: string | null; tax_pct: number | string; rounding_step: number | string; items: Array<{ name: string; quantity: number; unit_price: number | string; promo_name: string }> };
  return {
    number: row.number, status: row.status, customerName: row.customer_name, fulfilment: row.fulfilment, itemsTotal: Number(row.items_total), deliveryFee: Number(row.delivery_fee ?? 0), cancelReason: row.cancel_reason ?? "", createdAt: row.created_at,
    shopName: row.shop_name, slug: row.slug ?? "", whatsapp: row.whatsapp ?? "", instructions: row.instructions ?? "", taxPct: Number(row.tax_pct), roundingStep: Number(row.rounding_step),
    items: row.items.map((item) => ({ name: item.name, quantity: item.quantity, unitPrice: Number(item.unit_price), promoName: item.promo_name })),
  };
}

// ---------- For the shop ----------

export type OnlineOrderLine = {
  productId: string | null;
  productName: string;
  quantity: number;
  unitPrice: number;
  promoName: string;
  /** The SKU a website order line came with (see 20261206000100_website_link.sql). */
  sku?: string;
};

export type OnlineOrder = {
  id: string;
  number: string;
  status: OnlineOrderStatus;
  customerName: string;
  /** Digits with 62 in front. */
  customerPhone: string;
  fulfilment: Fulfilment;
  address: string;
  note: string;
  itemsTotal: number;
  deliveryFee: number;
  customerId: string | null;
  saleId: string | null;
  cancelReason: string;
  createdAt: string;
  acceptedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  items: OnlineOrderLine[];
  /** "website": handed over by the shop's own website (/website), already paid there. */
  source?: "shop" | "website";
  /** How a website order was paid. */
  paymentMethod?: PaymentMethod | null;
  /** A discount the website gave, off the items. Website prices already include any PPN. */
  discount?: number;
  /** Why a website order is waiting instead of recorded. Empty once it is recorded. */
  holdReason?: string;
};

/** What a website order came to: its prices already include PPN, less its discount, plus delivery. */
export function websiteOrderTotal(order: Pick<OnlineOrder, "itemsTotal" | "deliveryFee" | "discount">) {
  return order.itemsTotal - (order.discount ?? 0) + order.deliveryFee;
}

/** Whether each product is sold online, and its description there. Products not listed are sold online. */
export type OnlineListing = { productId: string; sellOnline: boolean; description: string };

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

export async function getOnlineSettings(): Promise<OnlineStoreSettings | null> {
  if (isAuthDisabled()) return demoGetOnlineSettings();
  const storeId = getStoreId();
  if (!storeId) return null;
  const { data, error } = await createClient().from("online_store_settings").select("enabled, slug, display_name, tagline, whatsapp, pickup, delivery, instructions, delivery_fee, free_delivery_from").eq("store_id", storeId).maybeSingle();
  if (error) throw error;
  return data ? { enabled: data.enabled, slug: data.slug, displayName: data.display_name, tagline: data.tagline, whatsapp: data.whatsapp, pickup: data.pickup, delivery: data.delivery, instructions: data.instructions, deliveryFee: Number(data.delivery_fee), freeDeliveryFrom: Number(data.free_delivery_from) } : null;
}

export async function saveOnlineSettings(settings: OnlineStoreSettings) {
  const values = validateOnlineSettings(settings);
  if (isAuthDisabled()) return demoSaveOnlineSettings(values);
  const { error } = await createClient().from("online_store_settings").upsert({
    store_id: requireStore("setting up the online store"),
    enabled: values.enabled, slug: values.slug, display_name: values.displayName, tagline: values.tagline, whatsapp: values.whatsapp,
    pickup: values.pickup, delivery: values.delivery, instructions: values.instructions, delivery_fee: values.deliveryFee, free_delivery_from: values.freeDeliveryFrom,
    updated_at: new Date().toISOString(),
  });
  if (error?.code === "23505") throw new Error("Another shop already uses that address. Choose another.");
  if (error) throw error;
}

export async function getOnlineListings(): Promise<OnlineListing[]> {
  if (isAuthDisabled()) return demoGetOnlineListings();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("products").select("id, sell_online, online_description").eq("store_id", storeId);
  if (error) throw error;
  return (data ?? []).map((row) => ({ productId: row.id, sellOnline: row.sell_online, description: row.online_description ?? "" }));
}

export async function saveOnlineListing(listing: OnlineListing) {
  const description = listing.description.trim();
  if (description.length > 1000) throw new Error("A description can be at most 1,000 characters.");
  if (isAuthDisabled()) return demoSaveOnlineListing({ ...listing, description });
  const { error } = await createClient().from("products").update({ sell_online: listing.sellOnline, online_description: description }).eq("store_id", requireStore("changing products")).eq("id", listing.productId);
  if (error) throw error;
}

type OrderRow = {
  id: string; number: string; status: OnlineOrderStatus; customer_name: string; customer_phone: string; fulfilment: Fulfilment; address: string; note: string; items_total: number | string; delivery_fee: number | string;
  customer_id: string | null; sale_id: string | null; cancel_reason: string; created_at: string; accepted_at: string | null; completed_at: string | null; cancelled_at: string | null;
  source: "shop" | "website"; payment_method: PaymentMethod | null; discount: number | string; hold_reason: string;
  online_order_items: Array<{ product_id: string | null; product_name: string; quantity: number; unit_price: number | string; promo_name: string; sku: string }>;
};

/** The newest 200 orders, with their items. */
export async function getOnlineOrders(): Promise<OnlineOrder[]> {
  if (isAuthDisabled()) return demoGetOnlineOrders();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient()
    .from("online_orders")
    .select("id, number, status, customer_name, customer_phone, fulfilment, address, note, items_total, delivery_fee, customer_id, sale_id, cancel_reason, created_at, accepted_at, completed_at, cancelled_at, source, payment_method, discount, hold_reason, online_order_items(product_id, product_name, quantity, unit_price, promo_name, sku)")
    .eq("store_id", storeId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data as OrderRow[]).map((row) => ({
    id: row.id, number: row.number, status: row.status, customerName: row.customer_name, customerPhone: row.customer_phone, fulfilment: row.fulfilment, address: row.address, note: row.note,
    itemsTotal: Number(row.items_total), deliveryFee: Number(row.delivery_fee), customerId: row.customer_id, saleId: row.sale_id, cancelReason: row.cancel_reason, createdAt: row.created_at,
    acceptedAt: row.accepted_at, completedAt: row.completed_at, cancelledAt: row.cancelled_at,
    source: row.source, paymentMethod: row.payment_method, discount: Number(row.discount), holdReason: row.hold_reason,
    items: row.online_order_items.map((item) => ({ productId: item.product_id, productName: item.product_name, quantity: item.quantity, unitPrice: Number(item.unit_price), promoName: item.promo_name, sku: item.sku })),
  }));
}

/** Records the order as a sale to the customer (added if their number is new). Returns the sale's id. */
export async function acceptOnlineOrder(orderId: string, paid: boolean, method: PaymentMethod): Promise<string> {
  if (isAuthDisabled()) return demoAcceptOnlineOrder(orderId, paid, method);
  const { data, error } = await createClient().rpc("accept_online_order", { target_store_id: requireStore("accepting orders"), target_order_id: orderId, target_paid: paid, target_payment_method: method });
  if (error) throw error;
  return String(data);
}

/** completed: an accepted order picked up or delivered. cancelled: a new order turned down. */
export async function setOnlineOrderStatus(orderId: string, status: "completed" | "cancelled", reason = "") {
  if (isAuthDisabled()) return demoSetOnlineOrderStatus(orderId, status, reason.trim());
  const { error } = await createClient().rpc("set_online_order_status", { target_store_id: requireStore("updating orders"), target_order_id: orderId, target_status: status, target_reason: reason.trim() });
  if (error) throw error;
}
