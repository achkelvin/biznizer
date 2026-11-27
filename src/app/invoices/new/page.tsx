"use client";

import { InvoiceEditor } from "../invoice-editor";

/** A new invoice, or a new quote with ?kind=quote. */
export default function NewInvoicePage() {
  return <InvoiceEditor invoiceId={null} />;
}
