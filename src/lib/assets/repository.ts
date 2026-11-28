// Fixed assets (aset tetap) and depreciation (penyusutan): equipment, furniture, computers,
// vehicles and buildings the business uses for more than a year.
//
// Only the register is stored (table fixed_assets, owner only). The depreciation schedule is
// worked out here, and buildJournal() in src/lib/accounting/journal.ts books from it:
//   bought        equipment / cash, bank, owner's capital, or opening balances
//   each month    depreciation / equipment worn down, dated the last day of the month
//   sold          cash or bank (what it fetched) and equipment worn down / equipment,
//                 with the gain to other income or the loss to other expenses
// Depreciation starts in the month it was bought and stops the month before it is sold.

import { demoCreateAsset, demoDeleteAsset, demoGetAssets, demoSetAssetDisposal, demoUpdateAsset } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { text, type Text } from "@/lib/locale";
import { createClient } from "@/lib/supabase/client";

export const ASSET_CATEGORIES = ["equipment", "furniture", "computer", "vehicle", "building", "other"] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

export const assetCategoryLabels: Record<AssetCategory, Text> = {
  equipment: text("Equipment & machines", "Peralatan & mesin"),
  furniture: text("Furniture & fittings", "Mebel & perlengkapan toko"),
  computer: text("Computers & devices", "Komputer & perangkat"),
  vehicle: text("Vehicles", "Kendaraan"),
  building: text("Buildings & renovation", "Bangunan & renovasi"),
  other: text("Other", "Lainnya"),
};

/** straight_line: the same each month. declining_balance: twice that rate on what is left at the start of each year. */
export type DepreciationMethod = "straight_line" | "declining_balance";
/** cash or bank; owner: the owner's own money (capital); opening: owned before the books started. */
export type AssetFunding = "cash" | "bank" | "owner" | "opening";
export type DisposalAccount = "cash" | "bank";

export type FixedAsset = {
  id: string;
  name: string;
  category: AssetCategory;
  /** YYYY-MM-DD. Depreciation starts in this month. */
  acquiredOn: string;
  /** Rupiah, like every other amount. */
  cost: number;
  /** Expected to be worth this at the end of its life; depreciation stops there. */
  residualValue: number;
  usefulLifeMonths: number;
  method: DepreciationMethod;
  paidFrom: AssetFunding;
  note: string;
  /** Set when sold or written off. Depreciation stops the month before. */
  disposedOn: string | null;
  /** What it fetched; 0 for a write-off. */
  disposalAmount: number;
  disposalTo: DisposalAccount;
  createdAt: string;
};

export type AssetInput = Pick<FixedAsset, "name" | "category" | "acquiredOn" | "cost" | "residualValue" | "usefulLifeMonths" | "method" | "paidFrom" | "note">;
export type DisposalInput = { disposedOn: string; amount: number; to: DisposalAccount };

/** Useful lives of the Indonesian tax groups for business assets, offered as presets. */
export const LIFE_PRESETS: Array<{ key: string; months: number; label: Text }> = [
  { key: "group1", months: 48, label: text("Group 1: 4 years (e.g. computers, wooden furniture)", "Kelompok 1: 4 tahun (mis. komputer, mebel kayu)") },
  { key: "group2", months: 96, label: text("Group 2: 8 years (e.g. cars, metal furniture)", "Kelompok 2: 8 tahun (mis. mobil, mebel logam)") },
  { key: "group3", months: 192, label: text("Group 3: 16 years", "Kelompok 3: 16 tahun") },
  { key: "group4", months: 240, label: text("Group 4: 20 years", "Kelompok 4: 20 tahun") },
  { key: "building", months: 240, label: text("Permanent building: 20 years", "Bangunan permanen: 20 tahun") },
];

// ---------- The schedule ----------

export type DepreciationRow = {
  /** YYYY-MM. */
  month: string;
  /** The month's last day, YYYY-MM-DD: when it is booked. */
  date: string;
  amount: number;
  /** Worn down so far, after this month. */
  accumulated: number;
  bookValue: number;
};

const pad = (value: number) => String(value).padStart(2, "0");

export function addMonths(month: string, count: number) {
  const [year, monthNumber] = month.split("-").map(Number);
  const index = year * 12 + (monthNumber - 1) + count;
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
}

export function monthEnd(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  return `${month}-${pad(new Date(Date.UTC(year, monthNumber, 0)).getUTCDate())}`;
}

type ScheduleFields = Pick<FixedAsset, "acquiredOn" | "cost" | "residualValue" | "usefulLifeMonths" | "method" | "disposedOn">;

/**
 * Month by month, in whole rupiah. Straight line spreads cost minus residual evenly (the
 * rounding evens out, so the total is exact). Declining balance takes 2 / years of what is left
 * at the start of each year of the asset's life, a twelfth each month, never below the
 * residual, and the rest in the last month. Stops the month before a sale.
 */
export function depreciationSchedule(asset: ScheduleFields): DepreciationRow[] {
  const depreciable = Math.max(0, Math.round(asset.cost - asset.residualValue));
  const life = Math.max(1, Math.round(asset.usefulLifeMonths));
  const first = asset.acquiredOn.slice(0, 7);
  const stopAt = asset.disposedOn ? asset.disposedOn.slice(0, 7) : null;
  const yearlyRate = 2 / (life / 12);
  const rows: DepreciationRow[] = [];
  let accumulated = 0;
  let yearStartValue = asset.cost;
  for (let index = 1; index <= life && accumulated < depreciable; index += 1) {
    const month = addMonths(first, index - 1);
    if (stopAt && month >= stopAt) break;
    let target: number;
    if (asset.method === "straight_line") {
      target = Math.round((depreciable * index) / life);
    } else {
      if ((index - 1) % 12 === 0) yearStartValue = asset.cost - accumulated;
      target = index === life ? depreciable : Math.min(depreciable, accumulated + Math.round((yearStartValue * yearlyRate) / 12));
    }
    const amount = target - accumulated;
    accumulated = target;
    if (amount > 0) rows.push({ month, date: monthEnd(month), amount, accumulated, bookValue: Math.round(asset.cost - accumulated) });
  }
  return rows;
}

/** Worn down by the end of a day (YYYY-MM-DD): the months booked up to then. */
export function accumulatedAt(asset: ScheduleFields, date: string) {
  return depreciationSchedule(asset).filter((row) => row.date <= date).reduce((sum, row) => sum + row.amount, 0);
}

/** What this month's depreciation is (YYYY-MM), 0 when there is none. */
export function depreciationIn(asset: ScheduleFields, month: string) {
  return depreciationSchedule(asset).find((row) => row.month === month)?.amount ?? 0;
}

/** On the day it was sold: what had been worn down, what it was still worth, and the gain (below 0, a loss). */
export function disposalResult(asset: FixedAsset) {
  const accumulated = depreciationSchedule(asset).reduce((sum, row) => sum + row.amount, 0);
  const bookValue = Math.round(asset.cost - accumulated);
  return { accumulated, bookValue, gain: Math.round(asset.disposalAmount - bookValue) };
}

export type AssetStatus = "in_use" | "fully_depreciated" | "disposed";

export function assetStatus(asset: FixedAsset, today: string): AssetStatus {
  if (asset.disposedOn && asset.disposedOn <= today) return "disposed";
  const schedule = depreciationSchedule(asset);
  const last = schedule[schedule.length - 1];
  return last && last.date < today && last.accumulated >= Math.round(asset.cost - asset.residualValue) ? "fully_depreciated" : "in_use";
}

/** The schedule added up per calendar year, for the schedule table. */
export function yearlySchedule(asset: ScheduleFields) {
  const years = new Map<string, { year: string; amount: number; accumulated: number; bookValue: number; months: number }>();
  for (const row of depreciationSchedule(asset)) {
    const year = row.month.slice(0, 4);
    const entry = years.get(year) ?? { year, amount: 0, accumulated: 0, bookValue: 0, months: 0 };
    years.set(year, { year, amount: entry.amount + row.amount, accumulated: row.accumulated, bookValue: row.bookValue, months: entry.months + 1 });
  }
  return Array.from(years.values());
}

// ---------- Checks ----------

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

export function validateAsset(input: AssetInput): AssetInput {
  const name = input.name.trim();
  if (!name) throw new Error("Give the asset a name.");
  if (!isDate(input.acquiredOn)) throw new Error("Choose the day it was bought.");
  const cost = Math.round(Number(input.cost));
  if (!(cost > 0)) throw new Error("Enter what it cost, above zero.");
  const residualValue = Math.round(Number(input.residualValue) || 0);
  if (residualValue < 0 || residualValue >= cost) throw new Error("The value at the end must be zero or more, and less than the cost.");
  const usefulLifeMonths = Number(input.usefulLifeMonths);
  if (!Number.isInteger(usefulLifeMonths) || usefulLifeMonths < 1 || usefulLifeMonths > 600) throw new Error("The useful life must be 1 to 600 months.");
  return { ...input, name, note: input.note.trim(), cost, residualValue, usefulLifeMonths };
}

// ---------- Reading and saving ----------

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

type AssetRow = {
  id: string; name: string; category: AssetCategory; acquired_on: string; cost: number | string; residual_value: number | string;
  useful_life_months: number; method: DepreciationMethod; paid_from: AssetFunding; note: string | null;
  disposed_on: string | null; disposal_amount: number | string; disposal_to: DisposalAccount; created_at: string;
};

const SELECT = "id, name, category, acquired_on, cost, residual_value, useful_life_months, method, paid_from, note, disposed_on, disposal_amount, disposal_to, created_at";

const fromRow = (row: AssetRow): FixedAsset => ({
  id: row.id,
  name: row.name,
  category: row.category,
  acquiredOn: row.acquired_on,
  cost: Number(row.cost),
  residualValue: Number(row.residual_value),
  usefulLifeMonths: row.useful_life_months,
  method: row.method,
  paidFrom: row.paid_from,
  note: row.note ?? "",
  disposedOn: row.disposed_on,
  disposalAmount: Number(row.disposal_amount),
  disposalTo: row.disposal_to,
  createdAt: row.created_at,
});

const toRow = (input: AssetInput) => ({
  name: input.name, category: input.category, acquired_on: input.acquiredOn, cost: input.cost, residual_value: input.residualValue,
  useful_life_months: input.usefulLifeMonths, method: input.method, paid_from: input.paidFrom, note: input.note,
});

/** Every asset, newest purchase first. */
export async function getAssets(): Promise<FixedAsset[]> {
  if (isAuthDisabled()) return demoGetAssets();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("fixed_assets").select(SELECT).eq("store_id", storeId).order("acquired_on", { ascending: false }).order("created_at", { ascending: false });
  if (error) throw error;
  return (data as AssetRow[]).map(fromRow);
}

export async function createAsset(input: AssetInput) {
  const values = validateAsset(input);
  if (isAuthDisabled()) return demoCreateAsset(values);
  const { error } = await createClient().from("fixed_assets").insert({ store_id: requireStore("adding assets"), ...toRow(values) });
  if (error) throw error;
}

/** Past depreciation is worked out again from the new figures. */
export async function updateAsset(assetId: string, input: AssetInput) {
  const values = validateAsset(input);
  if (isAuthDisabled()) return demoUpdateAsset(assetId, values);
  const { error } = await createClient().from("fixed_assets").update(toRow(values)).eq("store_id", requireStore("changing assets")).eq("id", assetId);
  // A check in the table: the sale would come before the new purchase day.
  if (error?.code === "23514") throw new Error("It was sold before that day. Take the sale back first, or choose an earlier day.");
  if (error) throw error;
}

/** Removes the asset and every entry it made in the books. */
export async function deleteAsset(assetId: string) {
  if (isAuthDisabled()) return demoDeleteAsset(assetId);
  const { error } = await createClient().from("fixed_assets").delete().eq("store_id", requireStore("deleting assets")).eq("id", assetId);
  if (error) throw error;
}

/** Sold (amount above 0) or written off (0). Null takes a sale back. */
export async function setAssetDisposal(asset: FixedAsset, disposal: DisposalInput | null) {
  if (disposal) {
    if (!isDate(disposal.disposedOn)) throw new Error("Choose the day it went.");
    if (disposal.disposedOn < asset.acquiredOn) throw new Error("It cannot go before the day it was bought.");
    if (!(disposal.amount >= 0)) throw new Error("What it fetched cannot be below zero.");
  }
  const values = disposal ? { disposedOn: disposal.disposedOn, amount: Math.round(disposal.amount), to: disposal.to } : null;
  if (isAuthDisabled()) return demoSetAssetDisposal(asset.id, values);
  const { error } = await createClient()
    .from("fixed_assets")
    .update(values ? { disposed_on: values.disposedOn, disposal_amount: values.amount, disposal_to: values.to } : { disposed_on: null, disposal_amount: 0, disposal_to: "cash" })
    .eq("store_id", requireStore("changing assets"))
    .eq("id", asset.id);
  if (error) throw error;
}
