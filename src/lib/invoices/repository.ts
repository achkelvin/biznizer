// Invoices and quotations (penawaran) for customers.
//
// A document is saved as a draft first. A quote can then be marked sent, accepted or declined,
// and turned into an invoice. Issuing an invoice records it as a "pay later" sale (issue_invoice
// in Supabase): stock goes down, the customer owes the total on the Debts page, and payments are
// recorded against that sale like any other. Lines are products from the catalog, at any price
// (for example a reseller price).

import { demoDeleteInvoice, demoGetInvoice, demoGetInvoices, demoIssueInvoice, demoSaveInvoice, demoSetQuoteStatus } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { localDateKey } from "@/lib/reports/summary";
import { createClient } from "@/lib/supabase/client";

export type DocumentKind = "invoice" | "quote";
export type QuoteStatus = "draft" | "sent" | "accepted" | "declined";
export type DocumentStatus = QuoteStatus | "issued";
export type DiscountKind = "percent" | "fixed";

export type InvoiceLine = {
  /** Null when the product was deleted after the document was saved. */
  productId: string | null;
  /** The product name when the document was saved. */
  description: string;
  quantity: number;
  unitPrice: number;
};

export type Invoice = {
  id: string;
  kind: DocumentKind;
  /** QUO-2026-0001 or INV-2026-0001. */
  number: string;
  status: DocumentStatus;
  customerId: string | null;
  /** The customer's name when the document was saved. */
  customerName: string;
  /** The document date, YYYY-MM-DD. */
  issuedOn: string;
  /** Invoices: when payment is due. Quotes: the last day the prices hold. YYYY-MM-DD or null. */
  dueOn: string | null;
  discountKind: DiscountKind;
  /** A percentage (0 to 100) or an amount in rupiah. */
  discountValue: number;
  notes: string;
  items: InvoiceLine[];
  /** Issued invoices: the sale it became. */
  saleId: string | null;
  /** Issued invoices: the tax and total it was issued with. Null before that. */
  tax: number | null;
  total: number | null;
  /** Invoices made from a quote: that quote. */
  sourceQuoteId: string | null;
  createdAt: string;
};

/** A document as shown: what is stored, plus what is known about it now. */
export type InvoiceView = Invoice & {
  /** Issued invoices: paid so far. 0 otherwise. */
  paidAmount: number;
  /** Quotes: the invoice made from it, if any. */
  madeInvoice: { id: string; number: string } | null;
};

export type InvoiceInput = {
  kind: DocumentKind;
  customerId: string;
  issuedOn: string;
  dueOn: string | null;
  discountKind: DiscountKind;
  discountValue: number;
  notes: string;
  items: Array<{ productId: string; quantity: number; unitPrice: number }>;
  /** Set when making a new invoice from this quote. */
  sourceQuoteId?: string | null;
};

export type PaymentState = "unpaid" | "partly_paid" | "paid";

/** The discount in rupiah: a % of the items, or a fixed amount no larger than the items. Same as invoice_discount() in Supabase. */
export function documentDiscount(itemsTotal: number, kind: DiscountKind, value: number) {
  return kind === "percent" ? Math.round((itemsTotal * value) / 100) : Math.min(value, itemsTotal);
}

/**
 * Items, discount, tax and total. An issued invoice keeps the tax and total it was issued with;
 * anything else uses the store's tax rate now, which is what issuing it would charge.
 */
export function documentTotals(document: Pick<Invoice, "items" | "discountKind" | "discountValue" | "tax" | "total">, taxPct: number) {
  const subtotal = document.items.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
  const discount = documentDiscount(subtotal, document.discountKind, document.discountValue);
  const tax = document.tax ?? Math.round(((subtotal - discount) * taxPct) / 100);
  const total = document.total ?? subtotal - discount + tax;
  return { subtotal, discount, tax, total };
}

/** Issued invoices: unpaid, partly paid or paid. Null for drafts and quotes. */
export function paymentState(document: InvoiceView): PaymentState | null {
  if (document.status !== "issued" || document.total === null) return null;
  if (document.paidAmount >= document.total - 0.5) return "paid";
  return document.paidAmount > 0 ? "partly_paid" : "unpaid";
}

/** An issued invoice not fully paid after its due date. `today` is YYYY-MM-DD. */
export function isOverdue(document: InvoiceView, today: string) {
  const state = paymentState(document);
  return (state === "unpaid" || state === "partly_paid") && Boolean(document.dueOn && document.dueOn < today);
}

/** A quote still waiting for an answer after the last day its prices hold. */
export function isExpiredQuote(document: InvoiceView, today: string) {
  return document.kind === "quote" && (document.status === "draft" || document.status === "sent") && Boolean(document.dueOn && document.dueOn < today);
}

/** Drafts, and quotes not answered yet, can still be edited. */
export const canEditDocument = (document: Invoice) => !document.saleId && (document.status === "draft" || (document.kind === "quote" && document.status === "sent"));

/** A YYYY-MM-DD date moved by a number of days. */
export function addDays(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T00:00:00`);
  date.setDate(date.getDate() + days);
  return localDateKey(date);
}

/** A new invoice with the same customer, lines and discount as a quote, dated today. */
export function invoiceFromQuote(quote: Invoice, dueDays: number): InvoiceInput {
  if (!quote.customerId) throw new Error("The customer on this quote was deleted. Edit the quote first.");
  if (quote.items.some((line) => !line.productId)) throw new Error("A product on this quote was deleted. Edit the quote first.");
  const today = localDateKey(new Date());
  return {
    kind: "invoice",
    customerId: quote.customerId,
    issuedOn: today,
    dueOn: addDays(today, dueDays),
    discountKind: quote.discountKind,
    discountValue: quote.discountValue,
    notes: quote.notes,
    items: quote.items.map((line) => ({ productId: line.productId as string, quantity: line.quantity, unitPrice: line.unitPrice })),
    sourceQuoteId: quote.id,
  };
}

function validate(input: InvoiceInput) {
  if (!input.customerId) throw new Error("Choose a customer.");
  if (input.items.length === 0) throw new Error("Add at least one item.");
  if (input.items.some((line) => !line.productId)) throw new Error("Choose a product on every line.");
  if (input.items.some((line) => !Number.isInteger(line.quantity) || line.quantity <= 0)) throw new Error("Quantities must be whole numbers above zero.");
  if (input.items.some((line) => !(line.unitPrice >= 0))) throw new Error("Prices cannot be negative.");
  if (!input.issuedOn) throw new Error("Enter the document date.");
  if (input.dueOn && input.dueOn < input.issuedOn) throw new Error("The due date cannot be before the document date.");
  if (!(input.discountValue >= 0) || (input.discountKind === "percent" && input.discountValue > 100)) throw new Error("The discount must be 0 to 100% or an amount of zero or more.");
  const subtotal = input.items.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
  if (input.discountKind === "fixed" && input.discountValue > subtotal) throw new Error("The discount is larger than the items.");
}

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

const SELECT = "id, kind, number, status, customer_id, customer_name, issued_on, due_on, discount_kind, discount_value, notes, sale_id, tax, total, source_quote_id, created_at, invoice_items(product_id, description, quantity, unit_price, position), sales(paid_amount)";

type InvoiceRow = {
  id: string;
  kind: DocumentKind;
  number: string;
  status: DocumentStatus;
  customer_id: string | null;
  customer_name: string;
  issued_on: string;
  due_on: string | null;
  discount_kind: DiscountKind;
  discount_value: number | string;
  notes: string;
  sale_id: string | null;
  tax: number | string | null;
  total: number | string | null;
  source_quote_id: string | null;
  created_at: string;
  invoice_items: Array<{ product_id: string | null; description: string; quantity: number; unit_price: number | string; position: number }>;
  sales: { paid_amount: number | string } | null;
};

const numberOrNull = (value: number | string | null) => (value === null ? null : Number(value));

function fromRow(row: InvoiceRow): Omit<InvoiceView, "madeInvoice"> {
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    status: row.status,
    customerId: row.customer_id,
    customerName: row.customer_name,
    issuedOn: row.issued_on,
    dueOn: row.due_on,
    discountKind: row.discount_kind,
    discountValue: Number(row.discount_value),
    notes: row.notes,
    items: [...row.invoice_items].sort((left, right) => left.position - right.position).map((line) => ({ productId: line.product_id, description: line.description, quantity: line.quantity, unitPrice: Number(line.unit_price) })),
    saleId: row.sale_id,
    tax: numberOrNull(row.tax),
    total: numberOrNull(row.total),
    sourceQuoteId: row.source_quote_id,
    createdAt: row.created_at,
    paidAmount: row.sales ? Number(row.sales.paid_amount) : 0,
  };
}

/** The newest 200 invoices and quotes. */
export async function getInvoices(): Promise<InvoiceView[]> {
  if (isAuthDisabled()) return demoGetInvoices();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("invoices").select(SELECT).eq("store_id", storeId).order("created_at", { ascending: false }).limit(200);
  if (error) throw error;
  const rows = (data as unknown as InvoiceRow[]).map(fromRow);
  return rows.map((row) => {
    const made = row.kind === "quote" ? rows.find((other) => other.sourceQuoteId === row.id) : undefined;
    return { ...row, madeInvoice: made ? { id: made.id, number: made.number } : null };
  });
}

export async function getInvoice(invoiceId: string): Promise<InvoiceView | null> {
  if (isAuthDisabled()) return demoGetInvoice(invoiceId);
  const storeId = getStoreId();
  if (!storeId) return null;
  const supabase = createClient();
  const { data, error } = await supabase.from("invoices").select(SELECT).eq("store_id", storeId).eq("id", invoiceId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = fromRow(data as unknown as InvoiceRow);
  if (row.kind !== "quote") return { ...row, madeInvoice: null };
  const { data: made, error: madeError } = await supabase.from("invoices").select("id, number").eq("store_id", storeId).eq("source_quote_id", invoiceId).maybeSingle();
  if (madeError) throw madeError;
  return { ...row, madeInvoice: made ? { id: made.id, number: made.number } : null };
}

/** Creates (invoiceId null) or updates a draft invoice or a quote. Returns its id. */
export async function saveInvoice(invoiceId: string | null, input: InvoiceInput): Promise<string> {
  validate(input);
  const clean: InvoiceInput = { ...input, notes: input.notes.trim(), dueOn: input.dueOn || null, sourceQuoteId: input.sourceQuoteId ?? null };
  if (isAuthDisabled()) return demoSaveInvoice(invoiceId, clean);
  const { data, error } = await createClient().rpc("save_invoice", {
    target_store_id: requireStore("writing invoices"),
    target_invoice_id: invoiceId,
    target_kind: clean.kind,
    target_customer_id: clean.customerId,
    target_issued_on: clean.issuedOn,
    target_due_on: clean.dueOn,
    target_discount_kind: clean.discountKind,
    target_discount_value: clean.discountValue,
    target_notes: clean.notes,
    target_items: clean.items.map((line) => ({ product_id: line.productId, quantity: line.quantity, unit_price: line.unitPrice })),
    target_source_quote_id: clean.sourceQuoteId,
  });
  if (error) throw error;
  return data as string;
}

/** Issues a draft invoice: it becomes a "pay later" sale. Returns the sale's id. */
export async function issueInvoice(invoiceId: string): Promise<string> {
  if (isAuthDisabled()) return demoIssueInvoice(invoiceId);
  const { data, error } = await createClient().rpc("issue_invoice", { target_store_id: requireStore("issuing invoices"), target_invoice_id: invoiceId });
  if (error) throw error;
  return data as string;
}

export async function setQuoteStatus(invoiceId: string, status: QuoteStatus) {
  if (isAuthDisabled()) return demoSetQuoteStatus(invoiceId, status);
  const { error } = await createClient().rpc("set_quote_status", { target_store_id: requireStore("changing quotes"), target_invoice_id: invoiceId, target_status: status });
  if (error) throw error;
}

/** Deletes a draft invoice or a quote. Issued invoices are sales and stay. */
export async function deleteInvoice(invoiceId: string) {
  if (isAuthDisabled()) return demoDeleteInvoice(invoiceId);
  const { error } = await createClient().from("invoices").delete().eq("store_id", requireStore("deleting invoices")).eq("id", invoiceId).is("sale_id", null);
  if (error) throw error;
}
