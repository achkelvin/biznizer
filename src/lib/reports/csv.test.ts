import { describe, expect, it } from "vitest";
import { toCsv } from "./csv";

describe("toCsv", () => {
  it("joins the header and rows with CRLF line endings", () => {
    expect(toCsv(["Product", "Qty"], [["Oud", 2], ["Musk", 5]])).toBe("Product,Qty\r\nOud,2\r\nMusk,5");
  });

  it("quotes cells with commas, quotes or line breaks", () => {
    expect(toCsv(["Note"], [["a, b"], ['say "hi"'], ["line\nbreak"]])).toBe('Note\r\n"a, b"\r\n"say ""hi"""\r\n"line\nbreak"');
  });

  it("neutralises text that a spreadsheet would run as a formula", () => {
    expect(toCsv(["Name"], [["=SUM(A1:A2)"], ["+62812"], ["@cmd"], ["-1+1"]])).toBe("Name\r\n'=SUM(A1:A2)\r\n'+62812\r\n'@cmd\r\n'-1+1");
  });

  it("leaves negative numbers as numbers", () => {
    expect(toCsv(["Change"], [[-3], [1.5]])).toBe("Change\r\n-3\r\n1.5");
  });
});
