// Cash shifts: open the drawer with the cash already in it, note cash going in or out, and
// close it by counting. The difference between counted and expected cash shows mistakes.

import { demoAddCashMove, demoCloseShift, demoGetOpenShift, demoGetShiftDetail, demoGetShifts, demoOpenShift } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { PaymentMethod } from "@/lib/sales/repository";
import { createClient } from "@/lib/supabase/client";

export type Shift = {
  id: string;
  openedAt: string;
  openingCash: number;
  closedAt: string | null;
  countedCash: number | null;
  /** Worked out when the shift is closed: opening cash + cash taken + cash moves - cash refunds. */
  expectedCash: number | null;
  note: string;
  /** The shop whose till it is. Null is the main shop. */
  locationId: string | null;
};

/** Cash put into (positive) or taken out of (negative) the drawer during a shift. */
export type CashMove = { id: string; shiftId: string; amount: number; reason: string; createdAt: string };

/** One payment taken during a shift: a sale paid at the till, or a customer paying what they owed. */
export type SalePayment = { id: string; saleId: string; amount: number; method: PaymentMethod; paidAt: string; shiftId: string | null };

/** Money given back on a return during a shift. Only cash refunds are linked to a shift: they come out of the till. */
export type ShiftRefund = { id: string; saleId: string; number: string; amount: number; method: PaymentMethod; createdAt: string };

export type ShiftDetail = {
  shift: Shift;
  payments: SalePayment[];
  cashMoves: CashMove[];
  refunds: ShiftRefund[];
  /** Sales recorded during the shift. */
  sales: Array<{ total: number; discount: number; tax: number; paidAmount: number }>;
};

/** Totals for a shift's recap. Pure maths, so it works the same for open and closed shifts. Same expected cash as close_shift. */
export function summarizeShift(detail: ShiftDetail) {
  const byMethod: Partial<Record<PaymentMethod, number>> = {};
  for (const payment of detail.payments) byMethod[payment.method] = (byMethod[payment.method] ?? 0) + payment.amount;
  const cashMoves = detail.cashMoves.reduce((sum, move) => sum + move.amount, 0);
  const received = detail.payments.reduce((sum, payment) => sum + payment.amount, 0);
  const refunds = detail.refunds.reduce((sum, refund) => sum + refund.amount, 0);
  const cashRefunds = detail.refunds.filter((refund) => refund.method === "cash").reduce((sum, refund) => sum + refund.amount, 0);
  const expectedCash = detail.shift.openingCash + (byMethod.cash ?? 0) + cashMoves - cashRefunds;
  const salesTotal = detail.sales.reduce((sum, sale) => sum + sale.total, 0);
  return {
    byMethod,
    received,
    cashMoves,
    /** Money given back on returns from this till. */
    refunds,
    expectedCash,
    salesCount: detail.sales.length,
    salesTotal,
    discounts: detail.sales.reduce((sum, sale) => sum + sale.discount, 0),
    tax: detail.sales.reduce((sum, sale) => sum + sale.tax, 0),
    /** Sold during the shift but not paid yet (pay later). */
    unpaid: detail.sales.reduce((sum, sale) => sum + Math.max(0, sale.total - sale.paidAmount), 0),
    /** Counted minus expected: below zero means cash is missing. */
    difference: detail.shift.countedCash === null ? null : detail.shift.countedCash - (detail.shift.expectedCash ?? expectedCash),
  };
}

type ShiftRow = { id: string; opened_at: string; opening_cash: number | string; closed_at: string | null; counted_cash: number | string | null; expected_cash: number | string | null; note: string; location_id?: string | null };

const toShift = (row: ShiftRow): Shift => ({
  id: row.id,
  openedAt: row.opened_at,
  openingCash: Number(row.opening_cash),
  closedAt: row.closed_at,
  countedCash: row.counted_cash === null ? null : Number(row.counted_cash),
  expectedCash: row.expected_cash === null ? null : Number(row.expected_cash),
  note: row.note ?? "",
  locationId: row.location_id ?? null,
});

const SHIFT_COLUMNS = "id, opened_at, opening_cash, closed_at, counted_cash, expected_cash, note, location_id";

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

/** The shift open now at a shop ("" is the main shop), or null. Sales made there while it is open are linked to it. */
export async function getOpenShift(locationId = ""): Promise<Shift | null> {
  if (isAuthDisabled()) return demoGetOpenShift(locationId);
  const storeId = getStoreId();
  if (!storeId) return null;
  const query = createClient().from("shifts").select(SHIFT_COLUMNS).eq("store_id", storeId).is("closed_at", null);
  const { data, error } = await (locationId ? query.eq("location_id", locationId) : query.is("location_id", null)).maybeSingle();
  if (error) throw error;
  return data ? toShift(data as ShiftRow) : null;
}

/** Recent shifts, newest first. */
export async function getShifts(limit = 30): Promise<Shift[]> {
  if (isAuthDisabled()) return demoGetShifts(limit);
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("shifts").select(SHIFT_COLUMNS).eq("store_id", storeId).order("opened_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data as ShiftRow[]).map(toShift);
}

export async function getShiftDetail(shiftId: string): Promise<ShiftDetail | null> {
  if (isAuthDisabled()) return demoGetShiftDetail(shiftId);
  const storeId = getStoreId();
  if (!storeId) return null;
  const supabase = createClient();
  const [shiftResult, paymentsResult, movesResult, salesResult, refundsResult] = await Promise.all([
    supabase.from("shifts").select(SHIFT_COLUMNS).eq("store_id", storeId).eq("id", shiftId).maybeSingle(),
    supabase.from("sale_payments").select("id, sale_id, amount, payment_method, paid_at, shift_id").eq("store_id", storeId).eq("shift_id", shiftId),
    supabase.from("shift_cash_moves").select("id, shift_id, amount, reason, created_at").eq("store_id", storeId).eq("shift_id", shiftId).order("created_at"),
    supabase.from("sales").select("total, discount, tax, paid_amount").eq("store_id", storeId).eq("shift_id", shiftId),
    supabase.from("sale_returns").select("id, sale_id, number, refund, refund_method, created_at").eq("store_id", storeId).eq("shift_id", shiftId).order("created_at"),
  ]);
  for (const result of [shiftResult, paymentsResult, movesResult, salesResult, refundsResult]) if (result.error) throw result.error;
  if (!shiftResult.data) return null;
  return {
    shift: toShift(shiftResult.data as ShiftRow),
    payments: (paymentsResult.data ?? []).map((row) => ({ id: row.id, saleId: row.sale_id, amount: Number(row.amount), method: row.payment_method, paidAt: row.paid_at, shiftId: row.shift_id })),
    cashMoves: (movesResult.data ?? []).map((row) => ({ id: row.id, shiftId: row.shift_id, amount: Number(row.amount), reason: row.reason, createdAt: row.created_at })),
    refunds: (refundsResult.data ?? []).map((row) => ({ id: row.id, saleId: row.sale_id, number: row.number, amount: Number(row.refund), method: row.refund_method, createdAt: row.created_at })),
    sales: (salesResult.data ?? []).map((row) => ({ total: Number(row.total), discount: Number(row.discount), tax: Number(row.tax), paidAmount: Number(row.paid_amount) })),
  };
}

/** Opens the till at a shop ("" is the main shop). */
export async function openShift(openingCash: number, locationId = "") {
  if (!(openingCash >= 0)) throw new Error("Opening cash cannot be negative.");
  if (isAuthDisabled()) return demoOpenShift(openingCash, locationId);
  const { error } = await createClient().rpc("open_shift", { target_store_id: requireStore("opening a shift"), target_opening_cash: openingCash, ...(locationId ? { target_location_id: locationId } : {}) });
  if (error) throw error;
}

/** Cash in (positive) or out (negative) of the open shift's drawer. */
export async function addCashMove(amount: number, reason: string, locationId = "") {
  if (!Number.isFinite(amount) || amount === 0) throw new Error("Enter an amount other than zero.");
  if (isAuthDisabled()) return demoAddCashMove(amount, reason.trim(), locationId);
  const { error } = await createClient().rpc("add_shift_cash_move", { target_store_id: requireStore("recording cash"), target_amount: amount, target_reason: reason.trim(), ...(locationId ? { target_location_id: locationId } : {}) });
  if (error) throw error;
}

export async function closeShift(countedCash: number, note: string, locationId = "") {
  if (!(countedCash >= 0)) throw new Error("Counted cash cannot be negative.");
  if (isAuthDisabled()) return demoCloseShift(countedCash, note.trim(), locationId);
  const { error } = await createClient().rpc("close_shift", { target_store_id: requireStore("closing a shift"), target_counted_cash: countedCash, target_note: note.trim(), ...(locationId ? { target_location_id: locationId } : {}) });
  if (error) throw error;
}
