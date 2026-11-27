// The status shown on an invoice or quote, in the list and on the document itself.

import { isExpiredQuote, isOverdue, paymentState, type InvoiceView } from "@/lib/invoices/repository";
import { text, type Text } from "@/lib/locale";

export type BadgeTone = "success" | "brand" | "muted" | "danger";

export const badgeClass: Record<BadgeTone, string> = {
  success: "bg-success-soft text-success",
  brand: "bg-brand-soft text-brand-strong",
  muted: "bg-ink/5 text-muted",
  danger: "border border-danger-line bg-danger-soft text-brand-strong",
};

/** `today` is YYYY-MM-DD. */
export function documentBadge(document: InvoiceView, today: string): { label: Text; tone: BadgeTone } {
  if (document.kind === "quote") {
    if (isExpiredQuote(document, today)) return { label: text("Expired", "Kedaluwarsa"), tone: "danger" };
    if (document.status === "sent") return { label: text("Sent", "Terkirim"), tone: "brand" };
    if (document.status === "accepted") return { label: text("Accepted", "Diterima"), tone: "success" };
    if (document.status === "declined") return { label: text("Declined", "Ditolak"), tone: "muted" };
    return { label: text("Draft", "Draf"), tone: "muted" };
  }
  const state = paymentState(document);
  if (!state) return { label: text("Draft", "Draf"), tone: "muted" };
  if (state === "paid") return { label: text("Paid", "Lunas"), tone: "success" };
  if (isOverdue(document, today)) return { label: text("Overdue", "Lewat jatuh tempo"), tone: "danger" };
  return state === "partly_paid" ? { label: text("Partly paid", "Dibayar sebagian"), tone: "brand" } : { label: text("Unpaid", "Belum dibayar"), tone: "brand" };
}

/** "Invoice" or "Quote", for headings and messages. */
export const kindLabel = (kind: InvoiceView["kind"]): Text => (kind === "quote" ? text("Quote", "Penawaran") : text("Invoice", "Invoice"));
