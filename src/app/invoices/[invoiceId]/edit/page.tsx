"use client";

import { use } from "react";

import { InvoiceEditor } from "../../invoice-editor";

export default function EditInvoicePage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = use(params);
  return <InvoiceEditor invoiceId={invoiceId} />;
}
