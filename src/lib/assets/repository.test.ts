import { describe, expect, it } from "vitest";
import { accumulatedAt, addMonths, assetStatus, depreciationSchedule, disposalResult, monthEnd, yearlySchedule, type FixedAsset } from "./repository";

// 10,000,000 over a year from mid January, worth 1,000,000 at the end: 750,000 a month.
const mixer = { acquiredOn: "2026-01-15", cost: 10000000, residualValue: 1000000, usefulLifeMonths: 12, method: "straight_line", disposedOn: null, disposalAmount: 0 } as FixedAsset;

describe("month helpers", () => {
  it("cross year ends in both directions", () => {
    expect(addMonths("2026-11", 2)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
  });

  it("know the last day of a month, leap years included", () => {
    expect(monthEnd("2026-02")).toBe("2026-02-28");
    expect(monthEnd("2028-02")).toBe("2028-02-29");
  });
});

describe("depreciationSchedule", () => {
  it("spreads straight line evenly from the month it was bought", () => {
    const rows = depreciationSchedule(mixer);
    expect(rows).toHaveLength(12);
    expect(rows[0]).toEqual({ month: "2026-01", date: "2026-01-31", amount: 750000, accumulated: 750000, bookValue: 9250000 });
    expect(rows[11]).toMatchObject({ month: "2026-12", accumulated: 9000000, bookValue: 1000000 });
  });

  it("evens out rounding, so the total is exact", () => {
    const rows = depreciationSchedule({ ...mixer, cost: 1000000, residualValue: 0, usefulLifeMonths: 7 });
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(1000000);
  });

  it("takes twice the rate on what is left each year with declining balance", () => {
    // Four years: 50% a year of 4,800,000, then of 2,400,000 and so on; the rest in the last month.
    const rows = depreciationSchedule({ ...mixer, cost: 4800000, residualValue: 0, usefulLifeMonths: 48, method: "declining_balance" });
    expect([rows[0].amount, rows[12].amount, rows[24].amount]).toEqual([200000, 100000, 50000]);
    expect(rows[47]).toMatchObject({ accumulated: 4800000, bookValue: 0 });
  });

  it("never goes below the residual value with declining balance", () => {
    const rows = depreciationSchedule({ ...mixer, cost: 4800000, residualValue: 3000000, usefulLifeMonths: 48, method: "declining_balance" });
    expect(rows).toHaveLength(9);
    expect(rows[8].bookValue).toBe(3000000);
  });

  it("stops the month before a sale", () => {
    expect(depreciationSchedule({ ...mixer, disposedOn: "2026-04-20" }).map((row) => row.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(depreciationSchedule({ ...mixer, disposedOn: "2026-01-20" })).toEqual([]);
  });
});

describe("accumulatedAt", () => {
  it("counts a month only once its last day is reached", () => {
    expect(accumulatedAt(mixer, "2026-02-27")).toBe(750000);
    expect(accumulatedAt(mixer, "2026-02-28")).toBe(1500000);
  });
});

describe("disposalResult", () => {
  it("compares what it fetched with what it was still worth", () => {
    const sold = { ...mixer, disposedOn: "2026-04-20" };
    expect(disposalResult({ ...sold, disposalAmount: 8000000 })).toEqual({ accumulated: 2250000, bookValue: 7750000, gain: 250000 });
    expect(disposalResult(sold).gain).toBe(-7750000);
  });
});

describe("assetStatus", () => {
  it("follows an asset from use to worn down to sold", () => {
    expect(assetStatus(mixer, "2026-12-31")).toBe("in_use");
    expect(assetStatus(mixer, "2027-01-01")).toBe("fully_depreciated");
    expect(assetStatus({ ...mixer, disposedOn: "2026-04-20" }, "2026-04-19")).toBe("in_use");
    expect(assetStatus({ ...mixer, disposedOn: "2026-04-20" }, "2026-04-20")).toBe("disposed");
  });
});

describe("yearlySchedule", () => {
  it("adds the months up per calendar year", () => {
    const years = yearlySchedule({ ...mixer, acquiredOn: "2026-11-01" });
    expect(years.map((row) => [row.year, row.months, row.amount])).toEqual([["2026", 2, 1500000], ["2027", 10, 7500000]]);
    expect(years[1]).toMatchObject({ accumulated: 9000000, bookValue: 1000000 });
  });
});
