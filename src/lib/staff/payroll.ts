// Payroll (penggajian): one run per month, with a payslip for each active staff member.
//
// A payslip is worked out from the staff member's pay settings, their attendance that month and
// the sales rung up under their login:
//   base       monthly: the month's salary. daily: the day rate times the days worked.
//   allowance  the monthly allowance.
//   overtime   overtime hours times the hourly overtime rate.
//   commission the commission % of their sales before tax.
//   bonus      typed in.
//   deductions monthly staff: each day absent without leave times the absence deduction,
//              plus anything typed in (for example a cash advance being paid back).
//   net        base + allowance + overtime + commission + bonus - deductions, never below zero.
// Saving keeps the run as a draft. Paying it records one Salaries expense per payslip (in
// Supabase, pay_payroll_run), so pay shows in the reports and the books. Undo takes them away.

import { demoDeletePayrollRun, demoGetPayrollRuns, demoPayPayrollRun, demoSavePayrollRun, demoUndoPayrollPayment } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { PaymentMethod } from "@/lib/sales/repository";
import { createClient } from "@/lib/supabase/client";

import { PAID_LEAVE, WORKED, type Attendance, type Staff, type StaffPay } from "./repository";

export type Payslip = {
  /** Null when the staff member was deleted after the run was saved. */
  staffId: string | null;
  staffName: string;
  daysWorked: number;
  paidLeaveDays: number;
  daysAbsent: number;
  overtimeHours: number;
  /** Sales before tax rung up under their login in the month. */
  salesTotal: number;
  base: number;
  allowance: number;
  overtime: number;
  commission: number;
  bonus: number;
  deductions: number;
  net: number;
  note: string;
  /** The Salaries expense recorded when the run was paid. */
  expenseId: string | null;
};

export type PayrollRun = {
  id: string;
  /** The month paid for, YYYY-MM. */
  period: string;
  status: "draft" | "paid";
  paidOn: string | null;
  paymentMethod: PaymentMethod | null;
  createdAt: string;
  slips: Payslip[];
};

const round2 = (value: number) => Math.round(value * 100) / 100;

/** The first and last day of a month, YYYY-MM-DD. */
export function monthRange(period: string) {
  const [year, month] = period.split("-").map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return { from: `${period}-01`, to: `${period}-${String(lastDay).padStart(2, "0")}` };
}

export const netPay = (slip: Pick<Payslip, "base" | "allowance" | "overtime" | "commission" | "bonus" | "deductions">) => Math.max(0, Math.round(slip.base + slip.allowance + slip.overtime + slip.commission + slip.bonus - slip.deductions));

/** What is taken off for days absent without leave (monthly staff only). */
export const absenceDeductionOf = (pay: StaffPay | null, daysAbsent: number) => (pay?.payType === "monthly" ? Math.round(daysAbsent * pay.absenceDeduction) : 0);

/** A staff member's payslip for a month. `attendance` may hold everyone's; only theirs is used. */
export function workOutPayslip(staff: Staff, pay: StaffPay, attendance: Attendance[], salesTotal: number, extras: { bonus: number; otherDeductions: number; note: string } = { bonus: 0, otherDeductions: 0, note: "" }): Payslip {
  const mine = attendance.filter((row) => row.staffId === staff.id);
  const daysWorked = mine.filter((row) => WORKED.includes(row.status)).length;
  const paidLeaveDays = mine.filter((row) => PAID_LEAVE.includes(row.status)).length;
  const daysAbsent = mine.filter((row) => row.status === "absent").length;
  const overtimeHours = round2(mine.reduce((sum, row) => sum + row.overtimeHours, 0));
  const slip = {
    staffId: staff.id,
    staffName: staff.name,
    daysWorked,
    paidLeaveDays,
    daysAbsent,
    overtimeHours,
    salesTotal: Math.round(salesTotal),
    base: pay.payType === "monthly" ? pay.basePay : Math.round(pay.basePay * daysWorked),
    allowance: pay.allowance,
    overtime: Math.round(overtimeHours * pay.overtimeRate),
    commission: Math.round((salesTotal * pay.commissionPct) / 100),
    bonus: Math.max(0, extras.bonus),
    deductions: absenceDeductionOf(pay, daysAbsent) + Math.max(0, extras.otherDeductions),
    note: extras.note,
    expenseId: null,
  };
  return { ...slip, net: netPay(slip) };
}

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

type SlipRow = { staff_id: string | null; staff_name: string; days_worked: number | string; paid_leave_days: number | string; days_absent: number | string; overtime_hours: number | string; sales_total: number | string; base: number | string; allowance: number | string; overtime: number | string; commission: number | string; bonus: number | string; deductions: number | string; net: number | string; note: string; expense_id: string | null };
type RunRow = { id: string; period: string; status: PayrollRun["status"]; paid_on: string | null; payment_method: PaymentMethod | null; created_at: string; payslips: SlipRow[] };

const slipFromRow = (row: SlipRow): Payslip => ({
  staffId: row.staff_id,
  staffName: row.staff_name,
  daysWorked: Number(row.days_worked),
  paidLeaveDays: Number(row.paid_leave_days),
  daysAbsent: Number(row.days_absent),
  overtimeHours: Number(row.overtime_hours),
  salesTotal: Number(row.sales_total),
  base: Number(row.base),
  allowance: Number(row.allowance),
  overtime: Number(row.overtime),
  commission: Number(row.commission),
  bonus: Number(row.bonus),
  deductions: Number(row.deductions),
  net: Number(row.net),
  note: row.note,
  expenseId: row.expense_id,
});

/** Every payroll run, newest month first. */
export async function getPayrollRuns(): Promise<PayrollRun[]> {
  if (isAuthDisabled()) return demoGetPayrollRuns();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("payroll_runs").select("id, period, status, paid_on, payment_method, created_at, payslips(staff_id, staff_name, days_worked, paid_leave_days, days_absent, overtime_hours, sales_total, base, allowance, overtime, commission, bonus, deductions, net, note, expense_id)").eq("store_id", storeId).order("period", { ascending: false });
  if (error) throw error;
  return (data as unknown as RunRow[]).map((row) => ({ id: row.id, period: row.period, status: row.status, paidOn: row.paid_on, paymentMethod: row.payment_method, createdAt: row.created_at, slips: row.payslips.map(slipFromRow).sort((left, right) => left.staffName.localeCompare(right.staffName)) }));
}

function validateSlips(slips: Payslip[]) {
  if (slips.length === 0) throw new Error("There is nobody to pay.");
  for (const slip of slips) {
    if ([slip.base, slip.allowance, slip.overtime, slip.commission, slip.bonus, slip.deductions].some((value) => !(value >= 0))) throw new Error(`Amounts for ${slip.staffName} cannot be negative.`);
    if (slip.net !== netPay(slip)) throw new Error(`Net pay for ${slip.staffName} does not add up.`);
  }
}

/** Saves the draft payroll for a month, replacing any draft saved for it. Returns the run id. */
export async function savePayrollRun(period: string, slips: Payslip[]): Promise<string> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error("Choose a month.");
  validateSlips(slips);
  if (isAuthDisabled()) return demoSavePayrollRun(period, slips);
  const { data, error } = await createClient().rpc("save_payroll_run", {
    target_store_id: requireStore("running payroll"),
    target_period: period,
    target_slips: slips.map((slip) => ({ staff_id: slip.staffId, staff_name: slip.staffName, days_worked: slip.daysWorked, paid_leave_days: slip.paidLeaveDays, days_absent: slip.daysAbsent, overtime_hours: slip.overtimeHours, sales_total: slip.salesTotal, base: slip.base, allowance: slip.allowance, overtime: slip.overtime, commission: slip.commission, bonus: slip.bonus, deductions: slip.deductions, net: slip.net, note: slip.note })),
  });
  if (error) throw error;
  return data as string;
}

/** Pays a draft run: a Salaries expense for each payslip, dated `paidOn`. */
export async function payPayrollRun(runId: string, paidOn: string, method: PaymentMethod) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) throw new Error("Choose the day it was paid.");
  if (isAuthDisabled()) return demoPayPayrollRun(runId, paidOn, method);
  const { error } = await createClient().rpc("pay_payroll_run", { target_store_id: requireStore("paying payroll"), target_run_id: runId, target_paid_on: paidOn, target_payment_method: method });
  if (error) throw error;
}

/** Takes the Salaries expenses away again and puts the run back to draft. */
export async function undoPayrollPayment(runId: string) {
  if (isAuthDisabled()) return demoUndoPayrollPayment(runId);
  const { error } = await createClient().rpc("undo_payroll_payment", { target_store_id: requireStore("changing payroll"), target_run_id: runId });
  if (error) throw error;
}

/** Deletes a draft run. A paid run must have its payment undone first. */
export async function deletePayrollRun(runId: string) {
  if (isAuthDisabled()) return demoDeletePayrollRun(runId);
  const { error } = await createClient().from("payroll_runs").delete().eq("store_id", requireStore("deleting payroll")).eq("id", runId).eq("status", "draft");
  if (error) throw error;
}
