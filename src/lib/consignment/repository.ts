// Consignment (konsinyasi), both ways:
//   out: our stock left with a customer (a shop or reseller) to sell. It leaves our shelf when it
//        goes. When the partner pays for what sold, that is a sale through record_sale() with the
//        consignment, so the shelf is not counted down twice. What did not sell comes back.
//   in:  a supplier's stock left with us to sell. It is on our shelf and the POS sells it as
//        usual. Recording how many sold makes a bill to the supplier on the Debts page; what did
//        not sell goes back to them.
// Stock and the counts on each line are kept in step by database functions: create_consignment,
// return_consignment, record_consignment_sold and delete_consignment.

import { getCustomers } from "@/lib/customers/repository";
import {
  demoCreateConsignment,
  demoDeleteConsignment,
  demoGetConsignments,
  demoRecordSupplierSold,
  demoReturnConsignment,
} from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { getSuppliers } from "@/lib/materials/repository";
import { recordSale, toSalePayload, type CartLine, type PaymentMethod, type SalePayload } from "@/lib/sales/repository";
import { createClient } from "@/lib/supabase/client";

export type ConsignmentDirection = "out" | "in";

export type ConsignmentLine = {
  id: string;
  productId: string;
  productName: string;
  /** out: what the partner pays us for each one sold. in: what we pay the supplier for each one sold. */
  unitPrice: number;
  /** Left with the partner (out) or received from the supplier (in). */
  quantity: number;
  sold: number;
  returned: number;
};

export type ConsignmentMove = {
  id: string;
  lineId: string;
  kind: "sold" | "returned";
  quantity: number;
  /** The sale for it (out) or the supplier bill (in). */
  saleId: string | null;
  payableId: string | null;
  createdAt: string;
};

export type Consignment = {
  id: string;
  direction: ConsignmentDirection;
  /** The customer holding our goods (out) or the supplier whose goods we hold (in). */
  partyId: string;
  partyName: string;
  /** The customer's phone, or the supplier's contact. */
  partyPhone: string;
  /** KON-0001, KON-0002 ... */
  reference: string;
  /** YYYY-MM-DD. */
  startedOn: string;
  note: string;
  /** Set once everything has been sold or given back. */
  closedAt: string | null;
  createdAt: string;
  lines: ConsignmentLine[];
  moves: ConsignmentMove[];
};

export type ConsignmentInput = {
  direction: ConsignmentDirection;
  partyId: string;
  startedOn: string;
  note: string;
  lines: Array<{ productId: string; quantity: number; unitPrice: number }>;
};

export type LineQuantity = { lineId: string; quantity: number };

/** Still with the partner (out) or still the supplier's (in): not sold and not given back. */
export const lineLeft = (line: Pick<ConsignmentLine, "quantity" | "sold" | "returned">) => line.quantity - line.sold - line.returned;

export function consignmentTotals(consignment: Consignment) {
  const totals = { placed: 0, sold: 0, returned: 0, left: 0, leftValue: 0, soldValue: 0 };
  for (const line of consignment.lines) {
    totals.placed += line.quantity;
    totals.sold += line.sold;
    totals.returned += line.returned;
    totals.left += lineLeft(line);
    totals.leftValue += lineLeft(line) * line.unitPrice;
    totals.soldValue += line.sold * line.unitPrice;
  }
  return totals;
}

export function validateConsignment(input: ConsignmentInput): ConsignmentInput {
  if (!input.partyId) throw new Error(input.direction === "out" ? "Choose who is holding the goods." : "Choose the supplier.");
  const lines = input.lines.filter((line) => line.productId);
  if (lines.length === 0) throw new Error("Add at least one product.");
  const seen = new Set<string>();
  for (const line of lines) {
    if (seen.has(line.productId)) throw new Error("A product is listed twice. Put it on one line.");
    seen.add(line.productId);
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) throw new Error("Each quantity must be a whole number above zero.");
    if (!Number.isFinite(line.unitPrice) || line.unitPrice < 0) throw new Error("A price cannot be below zero.");
  }
  return { ...input, note: input.note.trim(), lines: lines.map((line) => ({ ...line, unitPrice: Math.round(line.unitPrice) })) };
}

/** The quantities typed in, as lines to send: only those above zero, checked against what is left. */
export function lineQuantities(consignment: Consignment, typed: Record<string, number>): LineQuantity[] {
  const rows: LineQuantity[] = [];
  for (const line of consignment.lines) {
    const quantity = typed[line.id] ?? 0;
    if (quantity === 0) continue;
    if (!Number.isInteger(quantity) || quantity < 0) throw new Error("Enter whole numbers, zero or more.");
    if (quantity > lineLeft(line)) throw new Error(`Only ${lineLeft(line)} of ${line.productName} are left.`);
    rows.push({ lineId: line.id, quantity });
  }
  if (rows.length === 0) throw new Error("Enter at least one quantity.");
  return rows;
}

export type ConsignmentSaleOptions = { taxPct: number; roundingStep: number; paid: boolean; dueOn: string | null };

/**
 * The sale for consigned goods a partner paid for (direction out): at the agreed prices, with the
 * store's tax and rounding, and no member discount, points or stamps.
 */
export function consignmentSalePayload(saleId: string, consignment: Consignment, rows: LineQuantity[], method: PaymentMethod, options: ConsignmentSaleOptions): SalePayload {
  const cart: CartLine[] = rows.map((row) => {
    const line = consignment.lines.find((candidate) => candidate.id === row.lineId);
    if (!line) throw new Error("That product is not in this consignment.");
    return { key: line.id, productId: line.productId, name: line.productName, quantity: row.quantity, unitPrice: line.unitPrice };
  });
  return toSalePayload(saleId, cart, method, {
    customer: { id: consignment.partyId, discountPct: 0 },
    taxPct: options.taxPct,
    roundingStep: options.roundingStep,
    note: `Consignment ${consignment.reference}`,
    paid: options.paid,
    dueOn: options.dueOn,
    consignmentId: consignment.id,
  });
}

/** Records what a partner paid for (direction out) as a sale. Returns the sale's id. */
export async function sellConsignment(consignment: Consignment, rows: LineQuantity[], method: PaymentMethod, options: ConsignmentSaleOptions) {
  if (consignment.direction !== "out") throw new Error("Only goods left with a partner are sold this way.");
  const payload = consignmentSalePayload(crypto.randomUUID(), consignment, rows, method, options);
  await recordSale(payload);
  return payload.saleId;
}

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

const PAGE_SIZE = 1000;

async function fetchAll<Row>(query: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: unknown }>) {
  const rows: Row[] = [];
  for (let page = 0; ; page += 1) {
    const { data, error } = await query(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

/** Every consignment, newest first, with its lines and what has happened to them. */
export async function getConsignments(): Promise<Consignment[]> {
  if (isAuthDisabled()) return demoGetConsignments();
  const storeId = getStoreId();
  if (!storeId) return [];
  const supabase = createClient();
  const [rows, lineRows, moveRows, customers, suppliers, products] = await Promise.all([
    fetchAll<{ id: string; direction: ConsignmentDirection; customer_id: string | null; supplier_id: string | null; reference: string; started_on: string; note: string | null; closed_at: string | null; created_at: string }>((from, to) => supabase.from("consignments").select("id, direction, customer_id, supplier_id, reference, started_on, note, closed_at, created_at").eq("store_id", storeId).order("created_at", { ascending: false }).range(from, to)),
    fetchAll<{ id: string; consignment_id: string; product_id: string; unit_price: number | string; quantity: number; sold: number; returned: number }>((from, to) => supabase.from("consignment_lines").select("id, consignment_id, product_id, unit_price, quantity, sold, returned").eq("store_id", storeId).order("id").range(from, to)),
    fetchAll<{ id: string; consignment_id: string; line_id: string; kind: "sold" | "returned"; quantity: number; sale_id: string | null; payable_id: string | null; created_at: string }>((from, to) => supabase.from("consignment_moves").select("id, consignment_id, line_id, kind, quantity, sale_id, payable_id, created_at").eq("store_id", storeId).order("created_at").range(from, to)),
    getCustomers(),
    getSuppliers(),
    // Archived products too: old consignments still point at them.
    fetchAll<{ id: string; name: string }>((from, to) => supabase.from("products").select("id, name").eq("store_id", storeId).order("id").range(from, to)),
  ]);
  const customerById = new Map(customers.map((customer) => [customer.id, customer]));
  const supplierById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));
  const productNames = new Map(products.map((product) => [product.id, product.name]));
  return rows.map((row) => {
    const customer = row.customer_id ? customerById.get(row.customer_id) : undefined;
    const supplier = row.supplier_id ? supplierById.get(row.supplier_id) : undefined;
    return {
      id: row.id,
      direction: row.direction,
      partyId: (row.direction === "out" ? row.customer_id : row.supplier_id) ?? "",
      partyName: customer?.name ?? supplier?.name ?? "",
      partyPhone: customer?.phone ?? supplier?.contact ?? "",
      reference: row.reference,
      startedOn: row.started_on,
      note: row.note ?? "",
      closedAt: row.closed_at,
      createdAt: row.created_at,
      lines: lineRows.filter((line) => line.consignment_id === row.id).map((line) => ({ id: line.id, productId: line.product_id, productName: productNames.get(line.product_id) ?? "Deleted product", unitPrice: Number(line.unit_price), quantity: line.quantity, sold: line.sold, returned: line.returned })),
      moves: moveRows.filter((move) => move.consignment_id === row.id).map((move) => ({ id: move.id, lineId: move.line_id, kind: move.kind, quantity: move.quantity, saleId: move.sale_id, payableId: move.payable_id, createdAt: move.created_at })),
    };
  });
}

/** Records goods going to a partner (stock goes down) or coming from a supplier (stock goes up). Returns its reference. */
export async function createConsignment(input: ConsignmentInput): Promise<string> {
  const values = validateConsignment(input);
  if (isAuthDisabled()) return demoCreateConsignment(values);
  const { data, error } = await createClient().rpc("create_consignment", {
    target_store_id: requireStore("recording consignment"),
    target_consignment_id: crypto.randomUUID(),
    target_direction: values.direction,
    target_party_id: values.partyId,
    target_started_on: values.startedOn || null,
    target_note: values.note,
    target_lines: values.lines.map((line) => ({ product_id: line.productId, quantity: line.quantity, unit_price: line.unitPrice })),
  });
  if (error) throw error;
  return String(data);
}

/** Goods given back: from the partner to our shelf (out), or from our shelf to the supplier (in). */
export async function returnConsignment(consignmentId: string, rows: LineQuantity[]) {
  if (isAuthDisabled()) return demoReturnConsignment(consignmentId, rows);
  const { error } = await createClient().rpc("return_consignment", {
    target_store_id: requireStore("recording consignment"),
    target_consignment_id: consignmentId,
    target_lines: rows.map((row) => ({ line_id: row.lineId, quantity: row.quantity })),
  });
  if (error) throw error;
}

/** A supplier's goods that sold (direction in): makes one bill to the supplier for them. */
export async function recordSupplierSold(consignmentId: string, rows: LineQuantity[], dueOn: string | null) {
  if (isAuthDisabled()) return demoRecordSupplierSold(consignmentId, rows, dueOn);
  const { error } = await createClient().rpc("record_consignment_sold", {
    target_store_id: requireStore("recording consignment"),
    target_consignment_id: consignmentId,
    target_lines: rows.map((row) => ({ line_id: row.lineId, quantity: row.quantity })),
    target_due_on: dueOn,
  });
  if (error) throw error;
}

/** Takes back a consignment entered by mistake, putting stock back. Only while nothing has been sold or given back. */
export async function deleteConsignment(consignmentId: string) {
  if (isAuthDisabled()) return demoDeleteConsignment(consignmentId);
  const { error } = await createClient().rpc("delete_consignment", { target_store_id: requireStore("recording consignment"), target_consignment_id: consignmentId });
  if (error) throw error;
}
