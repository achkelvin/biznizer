import { describe, expect, it } from "vitest";
import type { ShopClock } from "@/lib/settings/repository";
import { bestPromo, buyGetOffer, freeUnits, fullCards, normalizePromo, type OfferLine, type ProductPromo, promoPrice, promoStatus, splitFree, stampsEarned, type StampSettings } from "./repository";

// Thursday 24 December 2026, 15:00 on the shop's clock.
const now: ShopClock = { day: "2026-12-24", time: "15:00", weekday: 4 };
const product = { id: "rose", categoryId: "floral", price: 100000 };

const promo = (overrides: Partial<ProductPromo> = {}) => normalizePromo({ id: "promo", kind: "percent", value: 10, productId: "rose", active: true, ...overrides });
const buyTwoGetOne = (overrides: Partial<ProductPromo> = {}) => promo({ id: "offer", kind: "buy_get", value: 0, buyQty: 2, getQty: 1, ...overrides });
const line = (overrides: Partial<OfferLine> = {}): OfferLine => ({ key: "rose", productId: "rose", categoryId: "floral", unitPrice: 100000, normalPrice: 100000, quantity: 1, ...overrides });

describe("promoStatus", () => {
  it("includes both the first and the last day", () => {
    expect(promoStatus(promo({ startsOn: now.day, endsOn: now.day }), now)).toBe("live");
  });

  it("tells a promo that has not started from one that is over", () => {
    expect(promoStatus(promo({ startsOn: "2026-12-25" }), now)).toBe("scheduled");
    expect(promoStatus(promo({ endsOn: "2026-12-23" }), now)).toBe("ended");
  });

  it("runs happy hours from the start time until just before the end time", () => {
    expect(promoStatus(promo({ startsAt: "15:00", endsAt: "17:00" }), now)).toBe("live");
    expect(promoStatus(promo({ startsAt: "13:00", endsAt: "15:00" }), now)).toBe("waiting");
  });

  it("waits on weekdays it does not run", () => {
    expect(promoStatus(promo({ weekdays: [4] }), now)).toBe("live");
    expect(promoStatus(promo({ weekdays: [0, 6] }), now)).toBe("waiting");
  });

  it("is off when switched off, whatever its dates", () => {
    expect(promoStatus(promo({ active: false, startsOn: "2026-12-25" }), now)).toBe("off");
  });
});

describe("promoPrice", () => {
  it("rounds a percentage to whole rupiah", () => {
    expect(promoPrice(9999, { kind: "percent", value: 15 })).toBe(8499);
  });

  it("never goes below zero", () => {
    expect(promoPrice(5000, { kind: "fixed", value: 8000 })).toBe(0);
  });
});

describe("bestPromo", () => {
  it("picks the lowest price across product and category promos", () => {
    const onProduct = promo({ id: "product", value: 10 });
    const onCategory = promo({ id: "category", kind: "fixed", value: 25000, productId: null, categoryId: "floral" });
    expect(bestPromo([onProduct, onCategory], product, now)?.id).toBe("category");
  });

  it("skips promos that are not running or are on something else", () => {
    const promos = [promo({ startsOn: "2026-12-25" }), promo({ productId: "oud" }), promo({ productId: null, categoryId: "woody" })];
    expect(bestPromo(promos, product, now)).toBeNull();
  });
});

describe("buyGetOffer", () => {
  it("prefers an offer on the product over a newer one on its category", () => {
    const onProduct = buyTwoGetOne({ id: "product", createdAt: "2026-12-01" });
    const onCategory = buyTwoGetOne({ id: "category", productId: null, categoryId: "floral", createdAt: "2026-12-20" });
    expect(buyGetOffer([onCategory, onProduct], product, now)?.id).toBe("product");
  });

  it("prefers the newest of two offers on the same product", () => {
    const older = buyTwoGetOne({ id: "older", createdAt: "2026-12-01" });
    const newer = buyTwoGetOne({ id: "newer", createdAt: "2026-12-20" });
    expect(buyGetOffer([older, newer], product, now)?.id).toBe("newer");
  });
});

describe("freeUnits", () => {
  it("gives a free item only for each complete group", () => {
    const freeFor = (quantity: number) => freeUnits([line({ quantity })], [buyTwoGetOne()], now).get("rose")?.free;
    expect(freeFor(2)).toBeUndefined();
    expect(freeFor(5)).toBe(1);
    expect(freeFor(6)).toBe(2);
  });

  it("pools a category offer and frees the cheapest item", () => {
    const offer = buyTwoGetOne({ productId: null, categoryId: "floral" });
    const lines = [line({ quantity: 2 }), line({ key: "lily", productId: "lily", unitPrice: 60000, normalPrice: 60000 })];
    const free = freeUnits(lines, [offer], now);
    expect([...free].map(([key, given]) => [key, given.free])).toEqual([["lily", 1]]);
  });

  it("does not count items already sold below their normal price", () => {
    expect(freeUnits([line({ quantity: 3, unitPrice: 90000 })], [buyTwoGetOne()], now).size).toBe(0);
  });
});

describe("splitFree", () => {
  const label = () => "Buy 2 get 1";

  it("moves the free items to their own line at price 0", () => {
    const result = splitFree([{ key: "rose", quantity: 3, unitPrice: 100000 }], new Map([["rose", { free: 1, promo: buyTwoGetOne() }]]), label);
    expect(result).toEqual([
      { key: "rose", quantity: 2, unitPrice: 100000 },
      { key: "rose:free", quantity: 1, unitPrice: 0, promoName: "Buy 2 get 1" },
    ]);
  });

  it("leaves no paid line behind when every item is free", () => {
    const result = splitFree([{ key: "lily", quantity: 1, unitPrice: 60000 }], new Map([["lily", { free: 1, promo: buyTwoGetOne() }]]), label);
    expect(result.map((row) => row.key)).toEqual(["lily:free"]);
  });
});

describe("stamp card", () => {
  const settings: StampSettings = { enabled: true, stampsNeeded: 10, earnPer: "item", minSpend: 0, reward: 50000 };

  it("earns one stamp per item", () => {
    expect(stampsEarned(3, 300000, settings)).toBe(3);
  });

  it("earns one stamp per sale that reaches the minimum spend", () => {
    const perSale: StampSettings = { ...settings, earnPer: "sale", minSpend: 100000 };
    expect(stampsEarned(3, 100000, perSale)).toBe(1);
    expect(stampsEarned(3, 99999, perSale)).toBe(0);
  });

  it("counts only full cards", () => {
    expect(fullCards(9, settings)).toBe(0);
    expect(fullCards(25, settings)).toBe(2);
  });

  it("gives nothing while switched off", () => {
    const off = { ...settings, enabled: false };
    expect(stampsEarned(3, 300000, off)).toBe(0);
    expect(fullCards(25, off)).toBe(0);
  });
});
