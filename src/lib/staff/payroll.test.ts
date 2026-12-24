import { describe, expect, it } from "vitest";
import { monthRange, netPay, workOutPayslip } from "./payroll";
import type { Attendance, AttendanceStatus, Staff, StaffPay } from "./repository";

// Only the fields a payslip reads matter here.
const staff = { id: "ayu", name: "Ayu" } as Staff;
const monthly = { payType: "monthly", basePay: 3000000, allowance: 200000, overtimeRate: 20000, commissionPct: 2, absenceDeduction: 100000 } as StaffPay;
const daily: StaffPay = { ...monthly, payType: "daily", basePay: 150000 };

const attended = (status: AttendanceStatus, overtimeHours = 0, staffId = "ayu") => ({ staffId, status, overtimeHours }) as Attendance;

describe("monthRange", () => {
  it("ends on the last day of the month, leap years included", () => {
    expect(monthRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthRange("2028-02").to).toBe("2028-02-29");
    expect(monthRange("2026-12").to).toBe("2026-12-31");
  });
});

describe("workOutPayslip", () => {
  it("adds up salary, allowance, overtime and commission for monthly staff", () => {
    const slip = workOutPayslip(staff, monthly, [attended("present", 1.5), attended("late", 1)], 5000000);
    expect(slip).toMatchObject({ base: 3000000, allowance: 200000, overtime: 50000, commission: 100000, deductions: 0, net: 3350000 });
  });

  it("deducts absence without leave but not paid leave", () => {
    const slip = workOutPayslip(staff, monthly, [attended("absent"), attended("absent"), attended("sick"), attended("leave")], 0);
    expect(slip).toMatchObject({ daysAbsent: 2, paidLeaveDays: 2, deductions: 200000, net: 3000000 });
  });

  it("pays daily staff for days worked and does not deduct absences as well", () => {
    const slip = workOutPayslip(staff, daily, [attended("present"), attended("late"), attended("absent"), attended("sick")], 0);
    expect(slip).toMatchObject({ daysWorked: 2, base: 300000, deductions: 0, net: 500000 });
  });

  it("ignores other people's attendance", () => {
    const slip = workOutPayslip(staff, daily, [attended("present"), attended("present", 3, "budi")], 0);
    expect(slip).toMatchObject({ daysWorked: 1, overtimeHours: 0 });
  });

  it("adds the bonus and takes typed-in deductions off on top of absences", () => {
    const slip = workOutPayslip(staff, monthly, [attended("absent")], 0, { bonus: 250000, otherDeductions: 50000, note: "Cash advance" });
    expect(slip).toMatchObject({ bonus: 250000, deductions: 150000, net: 3300000, note: "Cash advance" });
  });
});

describe("netPay", () => {
  it("never goes below zero", () => {
    expect(netPay({ base: 100000, allowance: 0, overtime: 0, commission: 0, bonus: 0, deductions: 150000 })).toBe(0);
  });
});
