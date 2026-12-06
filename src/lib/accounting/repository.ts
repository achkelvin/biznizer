// Loads everything the books are built from, and saves the manual journal entries.
//
// The journal itself is not stored: buildJournal() in ./journal.ts works it out from these
// records every time. Only manual entries (opening balances, equipment, bank fees, corrections)
// are saved, in journal_entries and journal_lines. The books are for the owner only.

import { getAssets } from "@/lib/assets/repository";
import { getCapitalMoves } from "@/lib/capital/repository";
import { getCustomers } from "@/lib/customers/repository";
import type { Payable, PayablePayment } from "@/lib/debts/repository";
import { demoDeleteJournalEntry, demoGetAccountingSources, demoGetJournalEntries, demoSaveJournalEntry } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { getExpensesInRange } from "@/lib/expenses/repository";
import type { InventoryMovement } from "@/lib/inventory/repository";
import { getMaterials, getSuppliers, type MaterialMovement, type MovementReason } from "@/lib/materials/repository";
import { getSalesInRange } from "@/lib/sales/history";
import { getReturnsInRange } from "@/lib/sales/returns";
import type { PaymentMethod } from "@/lib/sales/repository";
import type { SalePayment } from "@/lib/shifts/repository";
import { createClient } from "@/lib/supabase/client";

import { isAccountKey } from "./accounts";
import type { AccountingSources, ManualEntry, ManualEntryKind, ManualLine } from "./journal";

export type JournalEntryInput = { date: string; description: string; kind: ManualEntryKind; lines: ManualLine[] };

const PAGE_SIZE = 1000;
const round2 = (value: number) => Math.round(value * 100) / 100;

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

/** Reads every row of a query, a page at a time. */
async function fetchAll<Row>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> {
  const rows: Row[] = [];
  for (let index = 0; ; index += 1) {
    const { data, error } = await page(index * PAGE_SIZE, (index + 1) * PAGE_SIZE - 1);
    if (error) throw error;
    const list = (data ?? []) as Row[];
    rows.push(...list);
    if (list.length < PAGE_SIZE) return rows;
  }
}

/** Every record the journal is built from, from the first day up to now. */
export async function getAccountingSources(): Promise<AccountingSources> {
  if (isAuthDisabled()) return demoGetAccountingSources();
  const storeId = requireStore("opening the books");
  const supabase = createClient();
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);

  const [sales, customers, paymentRows, expenses, movementRows, materials, suppliers, payableRows, payablePaymentRows, capital, inventoryRows, productRows, entryRows, assets, returns] = await Promise.all([
    getSalesInRange(new Date(0), tomorrow),
    getCustomers(),
    fetchAll<{ id: string; sale_id: string; amount: number | string; payment_method: PaymentMethod; paid_at: string; shift_id: string | null }>((from, to) => supabase.from("sale_payments").select("id, sale_id, amount, payment_method, paid_at, shift_id").eq("store_id", storeId).order("paid_at").range(from, to)),
    getExpensesInRange("1970-01-01", "9999-12-31"),
    fetchAll<{ id: string; material_id: string; supplier_id: string | null; quantity_delta: number | string; unit_cost: number | string; reason: MovementReason; reference: string | null; created_at: string }>((from, to) => supabase.from("material_movements").select("id, material_id, supplier_id, quantity_delta, unit_cost, reason, reference, created_at").eq("store_id", storeId).order("created_at").range(from, to)),
    getMaterials(),
    getSuppliers(),
    fetchAll<{ id: string; supplier_id: string | null; description: string; amount: number | string; paid_amount: number | string; due_on: string | null; created_at: string; material_movement_id: string | null; consignment_id: string | null }>((from, to) => supabase.from("payables").select("id, supplier_id, description, amount, paid_amount, due_on, created_at, material_movement_id, consignment_id").eq("store_id", storeId).order("created_at").range(from, to)),
    fetchAll<{ id: string; payable_id: string; amount: number | string; payment_method: PaymentMethod; paid_at: string }>((from, to) => supabase.from("payable_payments").select("id, payable_id, amount, payment_method, paid_at").eq("store_id", storeId).order("paid_at").range(from, to)),
    getCapitalMoves(),
    fetchAll<{ id: string; product_id: string; quantity_delta: number; reason: string; reference: string | null; created_at: string }>((from, to) => supabase.from("inventory_movements").select("id, product_id, quantity_delta, reason, reference, created_at").eq("store_id", storeId).order("created_at").range(from, to)),
    // Archived products too: old sales and stock changes still point at them.
    fetchAll<{ id: string; name: string; cost: number | string | null }>((from, to) => supabase.from("products").select("id, name, cost").eq("store_id", storeId).order("id").range(from, to)),
    fetchAll<EntryRow>((from, to) => supabase.from("journal_entries").select(ENTRY_SELECT).eq("store_id", storeId).order("entry_date").range(from, to)),
    getAssets(),
    getReturnsInRange(new Date(0), tomorrow),
  ]);

  const customerNames = new Map(customers.map((customer) => [customer.id, customer.name]));
  const materialById = new Map(materials.map((material) => [material.id, material]));
  const supplierNames = new Map(suppliers.map((supplier) => [supplier.id, supplier.name]));
  const productNames = new Map(productRows.map((product) => [product.id, product.name]));

  const payments: SalePayment[] = paymentRows.map((row) => ({ id: row.id, saleId: row.sale_id, amount: Number(row.amount), method: row.payment_method, paidAt: row.paid_at, shiftId: row.shift_id }));
  const materialMovements: MaterialMovement[] = movementRows.map((row) => ({
    id: row.id,
    materialId: row.material_id,
    materialName: materialById.get(row.material_id)?.name ?? "Material",
    unit: materialById.get(row.material_id)?.unit ?? "pcs",
    supplierId: row.supplier_id,
    supplierName: row.supplier_id ? supplierNames.get(row.supplier_id) ?? null : null,
    quantityDelta: Number(row.quantity_delta),
    unitCost: Number(row.unit_cost),
    reason: row.reason,
    reference: row.reference,
    createdAt: row.created_at,
  }));
  const payables: Payable[] = payableRows.map((row) => ({ id: row.id, supplierId: row.supplier_id, supplierName: row.supplier_id ? supplierNames.get(row.supplier_id) ?? null : null, description: row.description, amount: Number(row.amount), paid: Number(row.paid_amount), dueOn: row.due_on, createdAt: row.created_at, materialMovementId: row.material_movement_id, consignmentId: row.consignment_id }));
  const payablePayments: PayablePayment[] = payablePaymentRows.map((row) => ({ id: row.id, payableId: row.payable_id, amount: Number(row.amount), method: row.payment_method, paidAt: row.paid_at }));
  const inventoryMovements: InventoryMovement[] = inventoryRows.map((row) => ({ id: row.id, productId: row.product_id, productName: productNames.get(row.product_id) ?? "Product", quantityDelta: row.quantity_delta, reason: row.reason, reference: row.reference, createdAt: row.created_at }));
  const manualEntries = entryRows.map(fromEntryRow);

  return {
    sales: sales.map((sale) => ({ ...sale, customerName: sale.customerId ? customerNames.get(sale.customerId) ?? null : null })),
    payments,
    expenses,
    materialMovements,
    payables,
    payablePayments,
    capital,
    inventoryMovements,
    productCosts: Object.fromEntries(productRows.map((product) => [product.id, Number(product.cost ?? 0)])),
    manualEntries,
    assets,
    returns,
  };
}

type EntryRow = { id: string; entry_date: string; description: string; kind: ManualEntryKind; created_at: string; journal_lines: Array<{ account: string; debit: number | string; credit: number | string; note: string; position: number }> };

const ENTRY_SELECT = "id, entry_date, description, kind, created_at, journal_lines(account, debit, credit, note, position)";

function fromEntryRow(row: EntryRow): ManualEntry {
  return {
    id: row.id,
    date: row.entry_date,
    description: row.description,
    kind: row.kind,
    createdAt: row.created_at,
    lines: [...row.journal_lines].sort((left, right) => left.position - right.position).filter((line) => isAccountKey(line.account)).map((line) => ({ account: line.account as ManualLine["account"], debit: Number(line.debit), credit: Number(line.credit), note: line.note })),
  };
}

/** The manual entries only, newest first. */
export async function getJournalEntries(): Promise<ManualEntry[]> {
  if (isAuthDisabled()) return demoGetJournalEntries();
  const storeId = requireStore("opening the books");
  const supabase = createClient();
  const rows = await fetchAll<EntryRow>((from, to) => supabase.from("journal_entries").select(ENTRY_SELECT).eq("store_id", storeId).order("entry_date", { ascending: false }).order("created_at", { ascending: false }).range(from, to));
  return rows.map(fromEntryRow);
}

/** Checks an entry and tidies it: empty lines dropped, amounts to the cent. Throws when it does not balance. */
export function cleanEntry(input: JournalEntryInput): JournalEntryInput {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Choose a date.");
  if (!input.description.trim()) throw new Error("Describe the entry.");
  const lines = input.lines.map((line) => ({ ...line, debit: round2(line.debit || 0), credit: round2(line.credit || 0), note: line.note.trim() })).filter((line) => line.debit !== 0 || line.credit !== 0);
  if (lines.length < 2) throw new Error("An entry needs at least two lines with an amount.");
  if (lines.some((line) => line.debit < 0 || line.credit < 0 || (line.debit > 0 && line.credit > 0))) throw new Error("Each line needs either a debit or a credit, not both.");
  const debit = round2(lines.reduce((sum, line) => sum + line.debit, 0));
  const credit = round2(lines.reduce((sum, line) => sum + line.credit, 0));
  if (debit !== credit) throw new Error("Debits and credits must be equal.");
  return { ...input, description: input.description.trim(), lines };
}

/** Saves a manual journal entry. Returns its id. */
export async function saveJournalEntry(input: JournalEntryInput): Promise<string> {
  const entry = cleanEntry(input);
  if (isAuthDisabled()) return demoSaveJournalEntry(entry);
  const { data, error } = await createClient().rpc("save_journal_entry", {
    target_store_id: requireStore("writing journal entries"),
    target_entry_date: entry.date,
    target_description: entry.description,
    target_kind: entry.kind,
    target_lines: entry.lines.map((line) => ({ account: line.account, debit: line.debit, credit: line.credit, note: line.note })),
  });
  if (error) throw error;
  return data as string;
}

export async function deleteJournalEntry(entryId: string) {
  if (isAuthDisabled()) return demoDeleteJournalEntry(entryId);
  const { error } = await createClient().from("journal_entries").delete().eq("store_id", requireStore("deleting journal entries")).eq("id", entryId);
  if (error) throw error;
}
