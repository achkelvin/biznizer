// Staff (karyawan) and their attendance.
//
// A staff member is someone who works for the shop; they do not need a login. Linking one to a
// team member's account makes the sales rung up under it count for their commission. Pay
// settings are kept apart (staff_pay in Supabase) so only the owner sees them: for managers
// `pay` is null. Payroll is in ./payroll.ts.

import { demoClearAttendance, demoCreateStaff, demoDeleteStaff, demoGetAttendance, demoGetSalesByUser, demoGetStaff, demoSaveAttendance, demoUpdateStaff } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { text, type Text } from "@/lib/locale";
import { getCurrentUserRole } from "@/lib/supabase/auth";
import { createClient } from "@/lib/supabase/client";

export type PayType = "monthly" | "daily";

export type StaffPay = {
  /** monthly: basePay is a month's salary. daily: basePay is paid for each day worked. */
  payType: PayType;
  basePay: number;
  /** Paid every month on top, e.g. transport and meals. */
  allowance: number;
  /** Paid for each hour of overtime. */
  overtimeRate: number;
  /** Monthly staff: taken off for each day absent without leave. */
  absenceDeduction: number;
  /** A share of the sales rung up under the staff member's login, 0 to 100. */
  commissionPct: number;
};

export const DEFAULT_PAY: StaffPay = { payType: "monthly", basePay: 0, allowance: 0, overtimeRate: 0, absenceDeduction: 0, commissionPct: 0 };

export type Staff = {
  id: string;
  name: string;
  phone: string;
  position: string;
  /** Their own login, or null. Sales recorded under it count for commission. */
  userId: string | null;
  /** YYYY-MM-DD, or null. */
  joinedOn: string | null;
  active: boolean;
  notes: string;
  /** Null when the person looking may not see pay (managers). */
  pay: StaffPay | null;
};

export type StaffInput = Omit<Staff, "id" | "pay">;

export const ATTENDANCE_STATUSES = ["present", "late", "sick", "permission", "leave", "absent"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const attendanceLabels: Record<AttendanceStatus, Text> = {
  present: text("Present", "Hadir"),
  late: text("Late", "Terlambat"),
  sick: text("Sick", "Sakit"),
  permission: text("Permission", "Izin"),
  leave: text("Leave", "Cuti"),
  absent: text("Absent", "Alpa"),
};

/** Present and late are days worked. Sick, permission and leave are days off, paid for monthly staff. */
export const WORKED: AttendanceStatus[] = ["present", "late"];
export const PAID_LEAVE: AttendanceStatus[] = ["sick", "permission", "leave"];

export type Attendance = {
  id: string;
  staffId: string;
  /** YYYY-MM-DD. */
  date: string;
  status: AttendanceStatus;
  /** HH:MM, or null. */
  clockIn: string | null;
  clockOut: string | null;
  overtimeHours: number;
  note: string;
};

export type AttendanceInput = Omit<Attendance, "id">;

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

function validateStaff(input: StaffInput, pay: StaffPay | null) {
  if (!input.name.trim()) throw new Error("Enter the staff member's name.");
  if (pay) {
    if ([pay.basePay, pay.allowance, pay.overtimeRate, pay.absenceDeduction].some((value) => !(value >= 0))) throw new Error("Pay amounts cannot be negative.");
    if (!(pay.commissionPct >= 0 && pay.commissionPct <= 100)) throw new Error("Commission must be between 0 and 100%.");
  }
}

const cleanStaff = (input: StaffInput): StaffInput => ({ ...input, name: input.name.trim(), phone: input.phone.trim(), position: input.position.trim(), notes: input.notes.trim(), userId: input.userId || null, joinedOn: input.joinedOn || null });

type StaffRow = { id: string; name: string; phone: string; position: string; user_id: string | null; joined_on: string | null; active: boolean; notes: string };
type PayRow = { staff_id: string; pay_type: PayType; base_pay: number | string; allowance: number | string; overtime_rate: number | string; absence_deduction: number | string; commission_pct: number | string };

const payFromRow = (row: PayRow): StaffPay => ({ payType: row.pay_type, basePay: Number(row.base_pay), allowance: Number(row.allowance), overtimeRate: Number(row.overtime_rate), absenceDeduction: Number(row.absence_deduction), commissionPct: Number(row.commission_pct) });
const payToRow = (pay: StaffPay) => ({ pay_type: pay.payType, base_pay: pay.basePay, allowance: pay.allowance, overtime_rate: pay.overtimeRate, absence_deduction: pay.absenceDeduction, commission_pct: pay.commissionPct, updated_at: new Date().toISOString() });

/** Everyone, active first, then by name. Pay is filled in for the owner only. */
export async function getStaff(): Promise<Staff[]> {
  if (isAuthDisabled()) return demoGetStaff();
  const storeId = getStoreId();
  if (!storeId) return [];
  const supabase = createClient();
  const [role, { data, error }] = await Promise.all([getCurrentUserRole(), supabase.from("staff").select("id, name, phone, position, user_id, joined_on, active, notes").eq("store_id", storeId).order("name")]);
  if (error) throw error;
  const isOwner = role === "owner";
  const pays = new Map<string, StaffPay>();
  if (isOwner) {
    const { data: payRows, error: payError } = await supabase.from("staff_pay").select("staff_id, pay_type, base_pay, allowance, overtime_rate, absence_deduction, commission_pct").eq("store_id", storeId);
    if (payError) throw payError;
    for (const row of payRows as PayRow[]) pays.set(row.staff_id, payFromRow(row));
  }
  return (data as StaffRow[])
    .map((row) => ({ id: row.id, name: row.name, phone: row.phone, position: row.position, userId: row.user_id, joinedOn: row.joined_on, active: row.active, notes: row.notes, pay: isOwner ? pays.get(row.id) ?? DEFAULT_PAY : null }))
    .sort((left, right) => Number(right.active) - Number(left.active) || left.name.localeCompare(right.name));
}

/** Adds a staff member; `pay` is saved too when given (owner only). Returns the new id. */
export async function createStaff(input: StaffInput, pay: StaffPay | null): Promise<string> {
  validateStaff(input, pay);
  const values = cleanStaff(input);
  if (isAuthDisabled()) return demoCreateStaff(values, pay ?? DEFAULT_PAY);
  const storeId = requireStore("adding staff");
  const supabase = createClient();
  const { data, error } = await supabase.from("staff").insert({ store_id: storeId, name: values.name, phone: values.phone, position: values.position, user_id: values.userId, joined_on: values.joinedOn, active: values.active, notes: values.notes }).select("id").single();
  if (error) throw error;
  if (pay) {
    const { error: payError } = await supabase.from("staff_pay").upsert({ staff_id: data.id, store_id: storeId, ...payToRow(pay) });
    if (payError) throw payError;
  }
  return data.id as string;
}

export async function updateStaff(staffId: string, input: StaffInput, pay: StaffPay | null) {
  validateStaff(input, pay);
  const values = cleanStaff(input);
  if (isAuthDisabled()) return demoUpdateStaff(staffId, values, pay);
  const storeId = requireStore("editing staff");
  const supabase = createClient();
  const { error } = await supabase.from("staff").update({ name: values.name, phone: values.phone, position: values.position, user_id: values.userId, joined_on: values.joinedOn, active: values.active, notes: values.notes }).eq("store_id", storeId).eq("id", staffId);
  if (error) throw error;
  if (pay) {
    const { error: payError } = await supabase.from("staff_pay").upsert({ staff_id: staffId, store_id: storeId, ...payToRow(pay) });
    if (payError) throw payError;
  }
}

/** Deletes a staff member and their attendance. Past payslips keep their name. */
export async function deleteStaff(staffId: string) {
  if (isAuthDisabled()) return demoDeleteStaff(staffId);
  const { error } = await createClient().from("staff").delete().eq("store_id", requireStore("deleting staff")).eq("id", staffId);
  if (error) throw error;
}

type AttendanceRow = { id: string; staff_id: string; work_date: string; status: AttendanceStatus; clock_in: string | null; clock_out: string | null; overtime_hours: number | string; note: string };

/** "08:05:00" from the database, "08:05" everywhere else. */
const shortTime = (value: string | null) => (value ? value.slice(0, 5) : null);

/** Attendance from `fromKey` to `toKey`, both YYYY-MM-DD and both included. */
export async function getAttendance(fromKey: string, toKey: string): Promise<Attendance[]> {
  if (isAuthDisabled()) return demoGetAttendance(fromKey, toKey);
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("attendance").select("id, staff_id, work_date, status, clock_in, clock_out, overtime_hours, note").eq("store_id", storeId).gte("work_date", fromKey).lte("work_date", toKey).order("work_date");
  if (error) throw error;
  return (data as AttendanceRow[]).map((row) => ({ id: row.id, staffId: row.staff_id, date: row.work_date, status: row.status, clockIn: shortTime(row.clock_in), clockOut: shortTime(row.clock_out), overtimeHours: Number(row.overtime_hours), note: row.note }));
}

/** Saves one day's attendance for some staff, replacing what was there for each of them. */
export async function saveAttendance(rows: AttendanceInput[]) {
  if (rows.some((row) => !(row.overtimeHours >= 0 && row.overtimeHours <= 24))) throw new Error("Overtime must be between 0 and 24 hours.");
  if (rows.some((row) => row.clockIn && row.clockOut && row.clockOut < row.clockIn)) throw new Error("Clock-out cannot be before clock-in.");
  if (rows.length === 0) return;
  const clean = rows.map((row) => ({ ...row, clockIn: row.clockIn || null, clockOut: row.clockOut || null, note: row.note.trim() }));
  if (isAuthDisabled()) return demoSaveAttendance(clean);
  const storeId = requireStore("recording attendance");
  const { error } = await createClient().from("attendance").upsert(
    clean.map((row) => ({ store_id: storeId, staff_id: row.staffId, work_date: row.date, status: row.status, clock_in: row.clockIn, clock_out: row.clockOut, overtime_hours: row.overtimeHours, note: row.note, updated_at: new Date().toISOString() })),
    { onConflict: "staff_id,work_date" },
  );
  if (error) throw error;
}

/** Removes a day's record for one staff member (nothing recorded). */
export async function clearAttendance(staffId: string, date: string) {
  if (isAuthDisabled()) return demoClearAttendance(staffId, date);
  const { error } = await createClient().from("attendance").delete().eq("store_id", requireStore("recording attendance")).eq("staff_id", staffId).eq("work_date", date);
  if (error) throw error;
}

const PAGE_SIZE = 1000;

/** Sales before tax rung up under each login between two days (YYYY-MM-DD, both included). */
export async function getSalesByUser(fromKey: string, toKey: string): Promise<Record<string, number>> {
  const from = new Date(`${fromKey}T00:00:00`);
  const to = new Date(`${toKey}T00:00:00`);
  to.setDate(to.getDate() + 1);
  if (isAuthDisabled()) return demoGetSalesByUser(from.toISOString(), to.toISOString());
  const storeId = getStoreId();
  if (!storeId) return {};
  const supabase = createClient();
  const totals: Record<string, number> = {};
  for (let page = 0; ; page += 1) {
    const { data, error } = await supabase.from("sales").select("user_id, total, tax, delivery_fee").eq("store_id", storeId).gte("created_at", from.toISOString()).lt("created_at", to.toISOString()).range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (error) throw error;
    for (const row of data as Array<{ user_id: string; total: number | string; tax: number | string | null; delivery_fee: number | string | null }>) totals[row.user_id] = (totals[row.user_id] ?? 0) + Number(row.total) - Number(row.tax ?? 0) - Number(row.delivery_fee ?? 0);
    if (data.length < PAGE_SIZE) return totals;
  }
}
