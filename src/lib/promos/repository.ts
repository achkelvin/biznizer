// Promos (a % or an amount off each unit, or "buy 2 get 1" offers, on one product or a whole
// category between two dates, optionally only at certain hours and on certain weekdays) and the stamp card (stamps on each sale, a full card is worth an
// amount off a later sale).
//
// Promo prices are worked out here and used by the POS as the item's price, so the database
// needs no promo rules for till sales: record_sale() records each item at the price it was sold
// at, and a free item is an item at price 0. The online shop works out the same prices in the
// database (online_price() and place_online_order()), because a visitor's browser is not trusted.
// Stamps are counted by record_sale() when the sale is saved, with the same rules as below.

import { demoCreatePromo, demoDeletePromo, demoGetPromos, demoGetStampSettings, demoSaveStampSettings, demoUpdatePromo } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { ShopClock } from "@/lib/settings/repository";
import { createClient } from "@/lib/supabase/client";

// ---------- Promos ----------

/** percent / fixed: off each unit. buy_get: buy `buyQty`, get `getQty` more free. */
export type PromoKind = "percent" | "fixed" | "buy_get";

export type ProductPromo = {
  id: string;
  /** The product it is on, or null for a promo on a whole category. */
  productId: string | null;
  /** The category it is on, when productId is null. */
  categoryId: string | null;
  /** Shown on the POS card, e.g. "Payday sale". May be empty. */
  name: string;
  kind: PromoKind;
  /** percent / fixed: a percentage (1 to 100) or an amount in rupiah, off each unit. buy_get: 0. */
  value: number;
  /** buy_get: how many to buy and how many more come free (buy 2 get 1: 2 and 1). Otherwise 0. */
  buyQty: number;
  getQty: number;
  /** First and last day, YYYY-MM-DD, both included. Null means no limit. */
  startsOn: string | null;
  endsOn: string | null;
  /** Happy hours: from and until what time of day it runs (HH:MM; "until" is not included). Both null: all day. */
  startsAt: string | null;
  endsAt: string | null;
  /** The days of the week it runs, 0 = Sunday to 6 = Saturday. Null: every day. */
  weekdays: number[] | null;
  /** Switched off promos are kept but not used. */
  active: boolean;
  /** When it was added. When two offers cover a product, the newest wins. */
  createdAt: string;
};

export type PromoInput = Omit<ProductPromo, "id" | "createdAt">;

/** waiting: within its days, but not at this hour or on this weekday. */
export type PromoStatus = "live" | "waiting" | "scheduled" | "ended" | "off";

/** What a promo is priced against: a product's id, category and normal price. */
export type PricedProduct = { id: string; categoryId?: string | null; price: number };

/** Promos saved before category promos and offers lack the newer fields. */
export function normalizePromo(row: Partial<ProductPromo> & Pick<ProductPromo, "id" | "kind" | "active">): ProductPromo {
  return {
    id: row.id,
    productId: row.productId ?? null,
    categoryId: row.categoryId ?? null,
    name: row.name ?? "",
    kind: row.kind,
    value: Number(row.value ?? 0),
    buyQty: Number(row.buyQty ?? 0),
    getQty: Number(row.getQty ?? 0),
    startsOn: row.startsOn ?? null,
    endsOn: row.endsOn ?? null,
    startsAt: row.startsAt ?? null,
    endsAt: row.endsAt ?? null,
    weekdays: row.weekdays && row.weekdays.length > 0 ? row.weekdays : null,
    active: row.active,
    createdAt: row.createdAt ?? "",
  };
}

/** Whether a promo is running at a moment on the shop's clock. Same rule as promo_runs_at() in the database. */
export function promoStatus(promo: ProductPromo, now: ShopClock): PromoStatus {
  if (!promo.active) return "off";
  if (promo.startsOn && now.day < promo.startsOn) return "scheduled";
  if (promo.endsOn && now.day > promo.endsOn) return "ended";
  if (promo.weekdays && !promo.weekdays.includes(now.weekday)) return "waiting";
  if (promo.startsAt && promo.endsAt && !(now.time >= promo.startsAt && now.time < promo.endsAt)) return "waiting";
  return "live";
}

/** Whether a promo is on this product: the product itself, or its category. */
export function promoCovers(promo: Pick<ProductPromo, "productId" | "categoryId">, product: PricedProduct) {
  if (promo.productId) return promo.productId === product.id;
  return Boolean(promo.categoryId) && promo.categoryId === (product.categoryId ?? null);
}

/** A unit price after a % or amount promo, in whole rupiah and never below zero. */
export function promoPrice(price: number, promo: Pick<ProductPromo, "kind" | "value">) {
  if (promo.kind === "buy_get") return price;
  const off = promo.kind === "percent" ? Math.round((price * promo.value) / 100) : Math.round(promo.value);
  return Math.max(0, price - off);
}

/** The running % or amount promo that gives a product its lowest price, or null when none is running. */
export function bestPromo(promos: ProductPromo[], product: PricedProduct, now: ShopClock): ProductPromo | null {
  let best: ProductPromo | null = null;
  for (const promo of promos) {
    if (promo.kind === "buy_get" || !promoCovers(promo, product) || promoStatus(promo, now) !== "live") continue;
    if (!best || promoPrice(product.price, promo) < promoPrice(product.price, best)) best = promo;
  }
  return best && promoPrice(product.price, best) < product.price ? best : null;
}

/**
 * The running "buy X get Y" offer on a product, or null. An offer on the product itself comes
 * before one on its category, and the newest comes first, the same order place_online_order() uses.
 */
export function buyGetOffer(promos: ProductPromo[], product: PricedProduct, now: ShopClock): ProductPromo | null {
  const offers = promos
    .filter((promo) => promo.kind === "buy_get" && promo.buyQty >= 1 && promo.getQty >= 1 && promoCovers(promo, product) && promoStatus(promo, now) === "live")
    .sort((left, right) => Number(left.productId === null) - Number(right.productId === null) || right.createdAt.localeCompare(left.createdAt));
  return offers[0] ?? null;
}

/** One line counted towards offers: what it is, how many, and the price it is sold at. */
export type OfferLine = { key: string; productId: string; categoryId?: string | null; unitPrice: number; normalPrice: number; quantity: number };

/**
 * Items given free by "buy X get Y" offers, per line key. Only items sold at their normal price
 * count, so an offer never adds to a price list, another promo or a bundle. Each offer pools its
 * products (a category offer mixes them), gives `getQty` free for every `buyQty + getQty`, and
 * the cheapest items are the free ones. A product counts in one offer only (see buyGetOffer).
 */
export function freeUnits(lines: OfferLine[], promos: ProductPromo[], now: ShopClock): Map<string, { free: number; promo: ProductPromo }> {
  const pools = new Map<string, { promo: ProductPromo; lines: OfferLine[] }>();
  for (const line of lines) {
    if (line.quantity <= 0 || line.unitPrice <= 0 || line.unitPrice !== line.normalPrice) continue;
    const offer = buyGetOffer(promos, { id: line.productId, categoryId: line.categoryId, price: line.normalPrice }, now);
    if (!offer) continue;
    const pool = pools.get(offer.id) ?? { promo: offer, lines: [] };
    pool.lines.push(line);
    pools.set(offer.id, pool);
  }
  const result = new Map<string, { free: number; promo: ProductPromo }>();
  for (const { promo, lines: pooled } of pools.values()) {
    const units = pooled.reduce((sum, line) => sum + line.quantity, 0);
    let left = Math.floor(units / (promo.buyQty + promo.getQty)) * promo.getQty;
    for (const line of [...pooled].sort((a, b) => a.unitPrice - b.unitPrice)) {
      if (left <= 0) break;
      const free = Math.min(left, line.quantity);
      result.set(line.key, { free, promo });
      left -= free;
    }
  }
  return result;
}

/**
 * Lines with their free items split off as lines at price 0, ready for totals and the sale.
 * `label` names the offer on the free line.
 */
export function splitFree<T extends { key: string; quantity: number; unitPrice: number; promoName?: string }>(lines: T[], free: Map<string, { free: number; promo: ProductPromo }>, label: (promo: ProductPromo) => string): T[] {
  return lines.flatMap((line) => {
    const given = free.get(line.key);
    if (!given || given.free <= 0) return [line];
    const paid = line.quantity - given.free;
    const freeLine = { ...line, key: `${line.key}:free`, quantity: given.free, unitPrice: 0, promoName: label(given.promo) };
    return paid > 0 ? [{ ...line, quantity: paid }, freeLine] : [freeLine];
  });
}

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function validatePromo(input: PromoInput): PromoInput {
  const productId = input.productId || null;
  const categoryId = productId ? null : input.categoryId || null;
  if (!productId && !categoryId) throw new Error("Choose a product or a category.");
  const startsOn = input.startsOn || null;
  const endsOn = input.endsOn || null;
  if (startsOn && endsOn && endsOn < startsOn) throw new Error("The last day must be on or after the first day.");
  const startsAt = input.startsAt || null;
  const endsAt = input.endsAt || null;
  if ((startsAt === null) !== (endsAt === null)) throw new Error("Enter both times, or neither to run all day.");
  if (startsAt && endsAt && !(TIME_PATTERN.test(startsAt) && TIME_PATTERN.test(endsAt))) throw new Error("Enter the times as HH:MM.");
  if (startsAt && endsAt && endsAt <= startsAt) throw new Error("The end time must be after the start time.");
  if (input.weekdays && input.weekdays.length === 0) throw new Error("Choose at least one day of the week.");
  const days = Array.from(new Set(input.weekdays ?? [])).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6).sort((left, right) => left - right);
  // Every day of the week is the same as no limit.
  const weekdays = days.length === 0 || days.length === 7 ? null : days;
  const base = { ...input, productId, categoryId, name: input.name.trim(), startsOn, endsOn, startsAt, endsAt, weekdays };
  if (input.kind === "buy_get") {
    if (!(Number.isInteger(input.buyQty) && input.buyQty >= 1 && input.buyQty <= 20)) throw new Error("Customers must buy 1 to 20 items.");
    if (!(Number.isInteger(input.getQty) && input.getQty >= 1 && input.getQty <= 20)) throw new Error("Give 1 to 20 items free.");
    return { ...base, value: 0 };
  }
  if (!(input.value > 0)) throw new Error("Enter how much the promo takes off.");
  if (input.kind === "percent" && input.value > 100) throw new Error("A percentage cannot be more than 100.");
  return { ...base, value: input.kind === "fixed" ? Math.round(input.value) : input.value, buyQty: 0, getQty: 0 };
}

type PromoRow = { id: string; product_id: string | null; category_id: string | null; name: string; kind: PromoKind; value: number | string; buy_qty: number | null; get_qty: number | null; starts_on: string | null; ends_on: string | null; starts_at: string | null; ends_at: string | null; weekdays: number[] | null; active: boolean; created_at: string };

export async function getPromos(): Promise<ProductPromo[]> {
  if (isAuthDisabled()) return demoGetPromos();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("product_promos").select("id, product_id, category_id, name, kind, value, buy_qty, get_qty, starts_on, ends_on, starts_at, ends_at, weekdays, active, created_at").eq("store_id", storeId).order("created_at", { ascending: false });
  if (error) throw error;
  return (data as PromoRow[]).map((row) => ({ id: row.id, productId: row.product_id, categoryId: row.category_id, name: row.name, kind: row.kind, value: Number(row.value), buyQty: row.buy_qty ?? 0, getQty: row.get_qty ?? 0, startsOn: row.starts_on, endsOn: row.ends_on, startsAt: row.starts_at ? row.starts_at.slice(0, 5) : null, endsAt: row.ends_at ? row.ends_at.slice(0, 5) : null, weekdays: row.weekdays && row.weekdays.length > 0 ? row.weekdays : null, active: row.active, createdAt: row.created_at }));
}

const toRow = (input: PromoInput) => ({ product_id: input.productId, category_id: input.categoryId, name: input.name, kind: input.kind, value: input.value, buy_qty: input.buyQty, get_qty: input.getQty, starts_on: input.startsOn, ends_on: input.endsOn, starts_at: input.startsAt, ends_at: input.endsAt, weekdays: input.weekdays, active: input.active });

export async function createPromo(input: PromoInput) {
  const values = validatePromo(input);
  if (isAuthDisabled()) return demoCreatePromo(values);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before adding promos.");
  const { error } = await createClient().from("product_promos").insert({ store_id: storeId, ...toRow(values) });
  if (error) throw error;
}

export async function updatePromo(promoId: string, input: PromoInput) {
  const values = validatePromo(input);
  if (isAuthDisabled()) return demoUpdatePromo(promoId, values);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before changing promos.");
  const { error } = await createClient().from("product_promos").update(toRow(values)).eq("store_id", storeId).eq("id", promoId);
  if (error) throw error;
}

/** Deletes a promo. Sales already made keep the price they were sold at. */
export async function deletePromo(promoId: string) {
  if (isAuthDisabled()) return demoDeletePromo(promoId);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before deleting promos.");
  const { error } = await createClient().from("product_promos").delete().eq("store_id", storeId).eq("id", promoId);
  if (error) throw error;
}

// ---------- Stamp card ----------

export type StampSettings = {
  enabled: boolean;
  /** Stamps that fill one card. */
  stampsNeeded: number;
  /** item: one stamp for each item bought. sale: one stamp per sale of at least minSpend. */
  earnPer: "item" | "sale";
  /** For earnPer "sale": the least a sale must come to, before tax (rupiah). */
  minSpend: number;
  /** What a full card takes off a sale (rupiah). */
  reward: number;
};

/** Used when a store has not set up a stamp card: switched off, 10 stamps, one per item. */
export const DEFAULT_STAMPS: StampSettings = { enabled: false, stampsNeeded: 10, earnPer: "item", minSpend: 0, reward: 0 };

/**
 * Stamps a sale earns. `itemCount` is the number of items, `spent` what the customer pays
 * before tax. Only sales with a customer earn stamps. record_sale() works this out again.
 */
export function stampsEarned(itemCount: number, spent: number, settings: StampSettings) {
  if (!settings.enabled) return 0;
  if (settings.earnPer === "sale") return spent >= settings.minSpend ? 1 : 0;
  return Math.max(0, itemCount);
}

/** Full cards in a stamp balance. */
export function fullCards(balance: number, settings: StampSettings) {
  if (!settings.enabled || !(settings.stampsNeeded > 0)) return 0;
  return Math.floor(balance / settings.stampsNeeded);
}

export async function getStampSettings(): Promise<StampSettings> {
  if (isAuthDisabled()) return demoGetStampSettings();
  const storeId = getStoreId();
  if (!storeId) return DEFAULT_STAMPS;
  const { data, error } = await createClient().from("stamp_settings").select("enabled, stamps_needed, earn_per, min_spend, reward").eq("store_id", storeId).maybeSingle();
  if (error) throw error;
  return data ? { enabled: data.enabled, stampsNeeded: data.stamps_needed, earnPer: data.earn_per, minSpend: Number(data.min_spend), reward: Number(data.reward) } : DEFAULT_STAMPS;
}

export async function saveStampSettings(settings: StampSettings) {
  if (!(Number.isInteger(settings.stampsNeeded) && settings.stampsNeeded >= 1 && settings.stampsNeeded <= 100)) throw new Error("A card needs between 1 and 100 stamps.");
  if (!(settings.minSpend >= 0)) throw new Error("The minimum spend cannot be negative.");
  if (!(settings.reward >= 0)) throw new Error("The reward cannot be negative.");
  if (settings.enabled && !(settings.reward > 0)) throw new Error("Enter what a full card is worth.");
  const values: StampSettings = { ...settings, minSpend: Math.round(settings.minSpend), reward: Math.round(settings.reward) };
  if (isAuthDisabled()) return demoSaveStampSettings(values);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before changing the stamp card.");
  const { error } = await createClient().from("stamp_settings").upsert({ store_id: storeId, enabled: values.enabled, stamps_needed: values.stampsNeeded, earn_per: values.earnPer, min_spend: values.minSpend, reward: values.reward, updated_at: new Date().toISOString() });
  if (error) throw error;
}
