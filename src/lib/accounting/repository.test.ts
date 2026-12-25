import { describe, expect, it } from "vitest";
import type { ManualLine } from "./journal";
import { cleanEntry, type JournalEntryInput } from "./repository";

const line = (account: ManualLine["account"], debit: number, credit: number, note = ""): ManualLine => ({ account, debit, credit, note });
const loan: JournalEntryInput = { date: "2026-01-31", description: "Bank loan", kind: "manual", lines: [line("bank", 1000, 0), line("loans", 0, 1000)] };

describe("cleanEntry", () => {
  it("trims text, rounds to the cent and drops empty lines", () => {
    const cleaned = cleanEntry({ ...loan, description: "  Bank loan ", lines: [line("bank", 1000.004, 0, " first "), line("cash", 0, 0), line("loans", 0, 1000)] });
    expect(cleaned).toEqual({ ...loan, lines: [line("bank", 1000, 0, "first"), line("loans", 0, 1000)] });
  });

  it("accepts cents that only add up after rounding", () => {
    // 0.1 + 0.2 is 0.30000000000000004 in floating point.
    expect(() => cleanEntry({ ...loan, lines: [line("cash", 0.1, 0), line("bank", 0.2, 0), line("loans", 0, 0.3)] })).not.toThrow();
  });

  it("treats a field left blank as zero", () => {
    expect(cleanEntry({ ...loan, lines: [line("bank", 1000, NaN), line("loans", NaN, 1000)] }).lines).toEqual(loan.lines);
  });

  it.each<[string, Partial<JournalEntryInput>, RegExp]>([
    ["without a date", { date: "" }, /Choose a date/],
    ["without a description", { description: "  " }, /Describe the entry/],
    ["with a single line", { lines: [line("bank", 1000, 0)] }, /at least two lines/],
    ["with a debit and a credit on one line", { lines: [line("bank", 1000, 1000), line("loans", 0, 1000)] }, /not both/],
    ["with a negative amount", { lines: [line("bank", -1000, 0), line("loans", 0, -1000)] }, /not both/],
    ["that does not balance", { lines: [line("bank", 1000, 0), line("loans", 0, 999)] }, /must be equal/],
  ])("refuses an entry %s", (_, change, message) => {
    expect(() => cleanEntry({ ...loan, ...change })).toThrow(message);
  });
});
