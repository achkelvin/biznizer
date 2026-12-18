import { describe, expect, it } from "vitest";
import { whatsappLink, whatsappNumber } from "./whatsapp";

describe("whatsappNumber", () => {
  it("adds the Indonesian country code to local numbers", () => {
    expect(whatsappNumber("0812-3456-7890")).toBe("6281234567890");
    expect(whatsappNumber("812 3456 7890")).toBe("6281234567890");
  });

  it("keeps numbers that already carry a country code", () => {
    expect(whatsappNumber("+62 812 3456 7890")).toBe("6281234567890");
    expect(whatsappNumber("+1 (415) 555-0100")).toBe("14155550100");
  });

  it("returns an empty string when there is no usable number", () => {
    expect(whatsappNumber(null)).toBe("");
    expect(whatsappNumber(undefined)).toBe("");
    expect(whatsappNumber("")).toBe("");
    expect(whatsappNumber("12345")).toBe("");
  });
});

describe("whatsappLink", () => {
  it("encodes the message into the link", () => {
    expect(whatsappLink("0812 3456 7890", "Total: Rp 50.000 & thanks!")).toBe(
      "https://wa.me/6281234567890?text=Total%3A%20Rp%2050.000%20%26%20thanks!",
    );
  });

  it("leaves the number out so WhatsApp asks who to send to", () => {
    expect(whatsappLink(null, "Hi")).toBe("https://wa.me/?text=Hi");
  });
});
