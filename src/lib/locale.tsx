"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type Language = "en" | "id";
export type Currency = "USD" | "IDR";

/**
 * Text in both languages. Use it for anything kept in state (status lines, errors), so it
 * shows in the language picked now, not the one active when the message was created.
 * For text written straight into the page, `t("English", "Indonesia")` is enough.
 */
export type Text = { en: string; id: string };
export const text = (en: string, id: string = en): Text => ({ en, id });

const paymentLabels: Record<string, Text> = { cash: text("Cash", "Tunai"), qris: text("QRIS"), transfer: text("Transfer", "Transfer"), card: text("Card", "Kartu"), other: text("Other", "Lainnya") };
const roleLabels: Record<string, Text> = { owner: text("Owner", "Pemilik"), manager: text("Manager", "Manajer"), staff: text("Staff", "Staf") };

type LocaleContextValue = {
  language: Language;
  currency: Currency;
  rate: number;
  rateStatus: "loading" | "live" | "cached";
  setLanguage: (language: Language) => void;
  setCurrency: (currency: Currency) => void;
  /** Shows a stored amount (rupiah) in the chosen currency. */
  formatMoney: (idrValue: number) => string;
  /** A stored amount (rupiah) in the chosen currency, for putting in an input box. */
  convertInput: (idrValue: number) => number;
  /** What was typed in the chosen currency, back as rupiah for saving. */
  parseInput: (value: string) => number;
  /** Picks the English or Indonesian version for the current language. */
  t: (en: string, id: string) => string;
  /** Shows a stored `Text` in the current language. */
  tx: (value: Text) => string;
  /** The Intl locale for numbers and dates: en-US or id-ID. */
  locale: "en-US" | "id-ID";
  formatDate: (value: string | Date, options?: Intl.DateTimeFormatOptions) => string;
  paymentLabel: (method: string) => string;
  roleLabel: (role: string) => string;
};

const fallbackRate = 16500;

// Every amount the app stores is in rupiah, the currency Vinoux buys and sells in. US dollars
// are only a view, converted at today's rate, so a rupiah price never drifts as the rate moves.
const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({ children }: { children: ReactNode }) {
  // Start from fixed defaults so the server HTML and the first browser render match, then
  // load this browser's saved choices right after mount. Reading localStorage during the
  // first render instead makes React report a hydration mismatch on every page.
  const [language, setLanguage] = useState<Language>("en");
  const [currency, setCurrency] = useState<Currency>("IDR");
  const [rate, setRate] = useState(fallbackRate);
  const [rateStatus, setRateStatus] = useState<LocaleContextValue["rateStatus"]>("loading");
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    const task = window.setTimeout(() => {
      if (window.localStorage.getItem("biznizer-language") === "id") setLanguage("id");
      if (window.localStorage.getItem("biznizer-currency") === "USD") setCurrency("USD");
      const savedRate = Number(window.localStorage.getItem("biznizer-usd-idr-rate"));
      if (savedRate > 0) {
        // Keep a live rate if the request below already answered.
        setRate((current) => (current === fallbackRate ? savedRate : current));
        setRateStatus((current) => (current === "loading" ? "cached" : current));
      }
      setRestored(true);
    }, 0);
    return () => window.clearTimeout(task);
  }, []);

  useEffect(() => {
    const loadRate = async () => {
      try {
        const response = await fetch("https://open.er-api.com/v6/latest/USD");
        if (!response.ok) throw new Error("Exchange rate request failed");
        const data = await response.json() as { rates?: { IDR?: number } };
        if (!data.rates?.IDR) throw new Error("IDR rate unavailable");
        setRate(data.rates.IDR);
        setRateStatus("live");
        window.localStorage.setItem("biznizer-usd-idr-rate", String(data.rates.IDR));
      } catch {
        setRateStatus((current) => current === "cached" ? current : "cached");
      }
    };

    void loadRate();
  }, []);

  // Save choices only after the saved ones are loaded, or the defaults would overwrite them.
  useEffect(() => {
    if (!restored) return;
    window.localStorage.setItem("biznizer-language", language);
    document.documentElement.lang = language === "id" ? "id" : "en";
  }, [language, restored]);

  useEffect(() => {
    if (!restored) return;
    window.localStorage.setItem("biznizer-currency", currency);
  }, [currency, restored]);

  const value = useMemo<LocaleContextValue>(() => {
    const locale = language === "id" ? "id-ID" : "en-US";
    const tx = (value: Text) => (language === "id" ? value.id : value.en);
    return {
    language,
    locale,
    t: (en, id) => (language === "id" ? id : en),
    tx,
    formatDate: (value, options = { dateStyle: "medium", timeStyle: "short" }) => new Intl.DateTimeFormat(locale, options).format(typeof value === "string" ? new Date(value) : value),
    paymentLabel: (method) => (paymentLabels[method] ? tx(paymentLabels[method]) : method),
    roleLabel: (role) => (roleLabels[role] ? tx(roleLabels[role]) : role),
    currency,
    rate,
    rateStatus,
    setLanguage,
    setCurrency,
    formatMoney: (idrValue) => new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      // "Rp 249,000" rather than "IDR 249,000" when the language is English.
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: currency === "IDR" ? 0 : 2,
    }).format(currency === "IDR" ? idrValue : idrValue / rate),
    convertInput: (idrValue) => currency === "IDR" ? idrValue : idrValue / rate,
    parseInput: (value) => {
      const parsed = Number(value) || 0;
      return currency === "IDR" ? parsed : parsed * rate;
    },
    };
  }, [currency, language, rate, rateStatus]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  const context = useContext(LocaleContext);
  if (!context) throw new Error("useLocale must be used inside LocaleProvider");
  return context;
}
