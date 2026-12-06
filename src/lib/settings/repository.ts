// Store-wide settings (tax, rounding, receipt footer, invoice details) and voucher codes.

import { demoCreateVoucher, demoDeleteVoucher, demoGetStoreSettings, demoGetVouchers, demoSaveStoreSettings, demoUpdateVoucher } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export const ROUNDING_STEPS = [0, 100, 500, 1000] as const;
export type RoundingStep = (typeof ROUNDING_STEPS)[number];

/** The shop's clock. Promo days and hours follow it, at the till and in the online store. */
export const TIME_ZONES = ["Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura"] as const;
export type TimeZone = (typeof TIME_ZONES)[number];
export const DEFAULT_TIME_ZONE: TimeZone = "Asia/Jakarta";
const asTimeZone = (value: unknown): TimeZone => (TIME_ZONES.includes(value as TimeZone) ? (value as TimeZone) : DEFAULT_TIME_ZONE);

/** A moment by the shop's clock: the day (YYYY-MM-DD), the time (HH:MM) and the weekday (0 = Sunday). */
export type ShopClock = { day: string; time: string; weekday: number };

const WEEKDAY_NUMBERS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Now (or `at`) by the shop's clock: the same clock store_local_now() reads in the database. */
export function shopClock(timeZone: string = DEFAULT_TIME_ZONE, at: Date = new Date()): ShopClock {
  const options: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" };
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { ...options, timeZone }).formatToParts(at);
  } catch {
    // A zone this browser does not know: its own clock.
    parts = new Intl.DateTimeFormat("en-US", options).formatToParts(at);
  }
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((row) => row.type === type)?.value ?? "";
  return { day: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}`, weekday: WEEKDAY_NUMBERS[part("weekday")] ?? at.getDay() };
}

export type StoreSettings = {
  /** PPN added on top of each sale after discounts, 0 to 100. 0 means no tax. */
  taxPct: number;
  /** Round each total to the nearest this many rupiah. 0 means no rounding. */
  roundingStep: RoundingStep;
  /** A line printed at the bottom of every receipt, e.g. opening hours or Instagram. */
  receiptFooter: string;
  /** Printed at the top of every invoice and quote: business name, address, phone. */
  invoiceHeader: string;
  /** Put on every new invoice and quote, e.g. the bank account to pay into. */
  invoiceNotes: string;
  /** How many days after the invoice date payment is due, unless changed on the invoice. */
  invoiceDueDays: number;
  /** The shop's time zone, for promo days and hours. */
  timeZone: TimeZone;
};

export const DEFAULT_SETTINGS: StoreSettings = { taxPct: 0, roundingStep: 0, receiptFooter: "", invoiceHeader: "", invoiceNotes: "", invoiceDueDays: 14, timeZone: DEFAULT_TIME_ZONE };

const asStep = (value: unknown): RoundingStep => (ROUNDING_STEPS.includes(Number(value) as RoundingStep) ? (Number(value) as RoundingStep) : 0);

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

export async function getStoreSettings(): Promise<StoreSettings> {
  if (isAuthDisabled()) return demoGetStoreSettings();
  const storeId = getStoreId();
  if (!storeId) return DEFAULT_SETTINGS;
  const { data, error } = await createClient().from("store_settings").select("tax_pct, rounding_step, receipt_footer, invoice_header, invoice_notes, invoice_due_days, time_zone").eq("store_id", storeId).maybeSingle();
  if (error) throw error;
  return data ? { taxPct: Number(data.tax_pct), roundingStep: asStep(data.rounding_step), receiptFooter: data.receipt_footer ?? "", invoiceHeader: data.invoice_header ?? "", invoiceNotes: data.invoice_notes ?? "", invoiceDueDays: Number(data.invoice_due_days ?? DEFAULT_SETTINGS.invoiceDueDays), timeZone: asTimeZone(data.time_zone) } : DEFAULT_SETTINGS;
}

export async function saveStoreSettings(settings: StoreSettings) {
  if (!(settings.taxPct >= 0 && settings.taxPct <= 100)) throw new Error("Tax must be between 0 and 100%.");
  if (!(Number.isInteger(settings.invoiceDueDays) && settings.invoiceDueDays >= 0 && settings.invoiceDueDays <= 365)) throw new Error("Days to pay must be a whole number from 0 to 365.");
  if (!TIME_ZONES.includes(settings.timeZone)) throw new Error("Choose the shop's time zone.");
  const clean: StoreSettings = { taxPct: settings.taxPct, roundingStep: asStep(settings.roundingStep), receiptFooter: settings.receiptFooter.trim(), invoiceHeader: settings.invoiceHeader.trim(), invoiceNotes: settings.invoiceNotes.trim(), invoiceDueDays: settings.invoiceDueDays, timeZone: settings.timeZone };
  if (isAuthDisabled()) return demoSaveStoreSettings(clean);
  const { error } = await createClient().from("store_settings").upsert({ store_id: requireStore("changing settings"), tax_pct: clean.taxPct, rounding_step: clean.roundingStep, receipt_footer: clean.receiptFooter, invoice_header: clean.invoiceHeader, invoice_notes: clean.invoiceNotes, invoice_due_days: clean.invoiceDueDays, time_zone: clean.timeZone, updated_at: new Date().toISOString() });
  if (error) throw error;
}

// ---------- Vouchers ----------

export type VoucherKind = "percent" | "fixed";

export type Voucher = {
  id: string;
  /** What the cashier types at the POS. Not case-sensitive. */
  code: string;
  name: string;
  kind: VoucherKind;
  /** A percentage (1 to 100) or an amount in rupiah. */
  value: number;
  /** The order must be at least this much (rupiah) before discounts. */
  minOrder: number;
  /** Last day the voucher works, YYYY-MM-DD, or null for no end date. */
  expiresOn: string | null;
  active: boolean;
};

export type VoucherInput = Omit<Voucher, "id">;

type VoucherRow = { id: string; code: string; name: string; kind: VoucherKind; value: number | string; min_order: number | string; expires_on: string | null; active: boolean };

function validateVoucher(input: VoucherInput) {
  if (!input.code.trim()) throw new Error("Enter a voucher code.");
  if (!(input.value > 0)) throw new Error("Enter the discount.");
  if (input.kind === "percent" && input.value > 100) throw new Error("A percentage cannot be above 100.");
  if (!(input.minOrder >= 0)) throw new Error("The minimum order cannot be negative.");
}

const cleanVoucher = (input: VoucherInput): VoucherInput => ({ ...input, code: input.code.trim().toUpperCase(), name: input.name.trim(), expiresOn: input.expiresOn || null });

export async function getVouchers(): Promise<Voucher[]> {
  if (isAuthDisabled()) return demoGetVouchers();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("vouchers").select("id, code, name, kind, value, min_order, expires_on, active").eq("store_id", storeId).order("code");
  if (error) throw error;
  return (data as VoucherRow[]).map((row) => ({ id: row.id, code: row.code, name: row.name, kind: row.kind, value: Number(row.value), minOrder: Number(row.min_order), expiresOn: row.expires_on, active: row.active }));
}

export async function createVoucher(input: VoucherInput) {
  validateVoucher(input);
  const values = cleanVoucher(input);
  if (isAuthDisabled()) return demoCreateVoucher(values);
  const { error } = await createClient().from("vouchers").insert({ store_id: requireStore("adding vouchers"), code: values.code, name: values.name, kind: values.kind, value: values.value, min_order: values.minOrder, expires_on: values.expiresOn, active: values.active });
  if (error) throw error;
}

export async function updateVoucher(voucherId: string, input: VoucherInput) {
  validateVoucher(input);
  const values = cleanVoucher(input);
  if (isAuthDisabled()) return demoUpdateVoucher(voucherId, values);
  const { error } = await createClient().from("vouchers").update({ code: values.code, name: values.name, kind: values.kind, value: values.value, min_order: values.minOrder, expires_on: values.expiresOn, active: values.active }).eq("store_id", requireStore("editing vouchers")).eq("id", voucherId);
  if (error) throw error;
}

/** Deletes a voucher. Past sales keep the code they used. */
export async function deleteVoucher(voucherId: string) {
  if (isAuthDisabled()) return demoDeleteVoucher(voucherId);
  const { error } = await createClient().from("vouchers").delete().eq("store_id", requireStore("deleting vouchers")).eq("id", voucherId);
  if (error) throw error;
}

export type VoucherProblem = "unknown" | "inactive" | "expired" | "min_order";

/** Why a voucher cannot be used on this order today, or null when it can. `today` is YYYY-MM-DD. */
export function voucherProblem(voucher: Voucher | undefined, subtotal: number, today: string): VoucherProblem | null {
  if (!voucher) return "unknown";
  if (!voucher.active) return "inactive";
  if (voucher.expiresOn && voucher.expiresOn < today) return "expired";
  if (subtotal < voucher.minOrder) return "min_order";
  return null;
}

export const findVoucher = (vouchers: Voucher[], code: string) => vouchers.find((voucher) => voucher.code.toUpperCase() === code.trim().toUpperCase());
