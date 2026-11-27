// Partners (rekanan): people or businesses who bring sales, such as a beauty salon, a reseller or
// an influencer, and earn a commission on each one: a percentage of the sale before tax, or a
// fixed amount per sale. The POS records the partner on the sale and record_sale() works out the
// commission. Paying a partner records a "Partner commissions" expense through pay_partner().

import {
  demoCreatePartner,
  demoDeletePartner,
  demoGetPartnerPayouts,
  demoGetPartners,
  demoGetPartnerSales,
  demoPayPartner,
  demoUndoPartnerPayout,
  demoUpdatePartner,
} from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { PaymentMethod } from "@/lib/sales/repository";
import { createClient } from "@/lib/supabase/client";

export type CommissionKind = "percent" | "fixed";

export type Partner = {
  id: string;
  name: string;
  phone: string;
  commissionKind: CommissionKind;
  /** A percentage (0 to 100) of each sale before tax, or rupiah per sale. */
  commissionValue: number;
  /** Switched-off partners keep their history but cannot be chosen at the POS. */
  active: boolean;
  note: string;
  createdAt: string;
};

export type PartnerInput = Omit<Partner, "id" | "createdAt">;

/** One sale a partner brought. `spent` is the total before tax, which commission is worked out on. */
export type PartnerSale = { saleId: string; partnerId: string; createdAt: string; spent: number; commission: number };

export type PartnerPayout = { id: string; partnerId: string; amount: number; paidOn: string; method: PaymentMethod; note: string; createdAt: string };

export type PayoutInput = { partnerId: string; amount: number; method: PaymentMethod; paidOn: string; note: string };

/** Same rule as record_sale() in Supabase. */
export function commissionFor(spent: number, partner: Pick<Partner, "commissionKind" | "commissionValue">) {
  const base = Math.max(0, spent);
  return partner.commissionKind === "percent" ? Math.round((base * partner.commissionValue) / 100) : Math.min(partner.commissionValue, base);
}

export function validatePartner(input: PartnerInput): PartnerInput {
  const name = input.name.trim();
  if (!name) throw new Error("Give the partner a name.");
  const value = Number(input.commissionValue);
  if (!Number.isFinite(value) || value < 0) throw new Error("Commission cannot be below zero.");
  if (input.commissionKind === "percent" && value > 100) throw new Error("A percentage commission can be at most 100%.");
  return { ...input, name, phone: input.phone.trim(), note: input.note.trim(), commissionValue: input.commissionKind === "fixed" ? Math.round(value) : value };
}

/** Sales, money spent and commission for each partner. */
export type PartnerStats = { sales: number; spent: number; commission: number };

export function partnerStats(sales: PartnerSale[]) {
  const stats = new Map<string, PartnerStats>();
  for (const sale of sales) {
    const row = stats.get(sale.partnerId) ?? { sales: 0, spent: 0, commission: 0 };
    stats.set(sale.partnerId, { sales: row.sales + 1, spent: row.spent + sale.spent, commission: row.commission + sale.commission });
  }
  return stats;
}

/** Commission earned so far minus what has been paid, for each partner. */
export function partnerOwed(sales: PartnerSale[], payouts: PartnerPayout[]) {
  const owed = new Map<string, number>();
  for (const sale of sales) owed.set(sale.partnerId, (owed.get(sale.partnerId) ?? 0) + sale.commission);
  for (const payout of payouts) owed.set(payout.partnerId, (owed.get(payout.partnerId) ?? 0) - payout.amount);
  return owed;
}

type PartnerRow = { id: string; name: string; phone: string | null; commission_kind: CommissionKind; commission_value: number | string; active: boolean; note: string | null; created_at: string };

const fromRow = (row: PartnerRow): Partner => ({ id: row.id, name: row.name, phone: row.phone ?? "", commissionKind: row.commission_kind, commissionValue: Number(row.commission_value), active: row.active, note: row.note ?? "", createdAt: row.created_at });

const toRow = (input: PartnerInput) => ({ name: input.name, phone: input.phone, commission_kind: input.commissionKind, commission_value: input.commissionValue, active: input.active, note: input.note });

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

const PAGE_SIZE = 1000;

export async function getPartners(): Promise<Partner[]> {
  if (isAuthDisabled()) return demoGetPartners();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("partners").select("id, name, phone, commission_kind, commission_value, active, note, created_at").eq("store_id", storeId).order("name");
  if (error) throw error;
  return (data as PartnerRow[]).map(fromRow);
}

export async function createPartner(input: PartnerInput) {
  const values = validatePartner(input);
  if (isAuthDisabled()) return demoCreatePartner(values);
  const { error } = await createClient().from("partners").insert({ store_id: requireStore("adding partners"), ...toRow(values) });
  if (error) throw error;
}

export async function updatePartner(partnerId: string, input: PartnerInput) {
  const values = validatePartner(input);
  if (isAuthDisabled()) return demoUpdatePartner(partnerId, values);
  const { error } = await createClient().from("partners").update(toRow(values)).eq("store_id", requireStore("changing partners")).eq("id", partnerId);
  if (error) throw error;
}

export async function deletePartner(partnerId: string) {
  if (isAuthDisabled()) return demoDeletePartner(partnerId);
  const { error } = await createClient().from("partners").delete().eq("store_id", requireStore("deleting partners")).eq("id", partnerId);
  // Sales point at the partner, so the database refuses (foreign key) once they have any.
  if (error?.code === "23503") throw new Error("This partner has sales, so they cannot be deleted. Switch them off instead.");
  if (error) throw error;
}

/** Every sale that has a partner, oldest first. */
export async function getPartnerSales(): Promise<PartnerSale[]> {
  if (isAuthDisabled()) return demoGetPartnerSales();
  const storeId = getStoreId();
  if (!storeId) return [];
  const supabase = createClient();
  const rows: Array<{ id: string; partner_id: string; created_at: string; total: number | string; tax: number | string | null; partner_commission: number | string }> = [];
  for (let page = 0; ; page += 1) {
    const { data, error } = await supabase.from("sales").select("id, partner_id, created_at, total, tax, partner_commission").eq("store_id", storeId).not("partner_id", "is", null).order("created_at").range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return rows.map((row) => ({ saleId: row.id, partnerId: row.partner_id, createdAt: row.created_at, spent: Number(row.total) - Number(row.tax ?? 0), commission: Number(row.partner_commission) }));
}

export async function getPartnerPayouts(): Promise<PartnerPayout[]> {
  if (isAuthDisabled()) return demoGetPartnerPayouts();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("partner_payouts").select("id, partner_id, amount, paid_on, payment_method, note, created_at").eq("store_id", storeId).order("paid_on", { ascending: false }).order("created_at", { ascending: false });
  if (error) throw error;
  return data.map((row) => ({ id: row.id, partnerId: row.partner_id, amount: Number(row.amount), paidOn: row.paid_on, method: row.payment_method as PaymentMethod, note: row.note ?? "", createdAt: row.created_at }));
}

/** Pays a partner: a payout plus a "Partner commissions" expense, never more than they are owed. */
export async function payPartner(input: PayoutInput) {
  const amount = Math.round(input.amount);
  if (!(amount > 0)) throw new Error("Enter an amount above zero.");
  if (isAuthDisabled()) return demoPayPartner({ ...input, amount, note: input.note.trim() });
  const { error } = await createClient().rpc("pay_partner", {
    target_store_id: requireStore("paying partners"),
    target_partner_id: input.partnerId,
    target_amount: amount,
    target_payment_method: input.method,
    target_paid_on: input.paidOn || null,
    target_note: input.note.trim(),
  });
  if (error) throw error;
}

/** Takes a payout back, with its expense. */
export async function undoPartnerPayout(payoutId: string) {
  if (isAuthDisabled()) return demoUndoPartnerPayout(payoutId);
  const { error } = await createClient().rpc("undo_partner_payout", { target_store_id: requireStore("paying partners"), target_payout_id: payoutId });
  if (error) throw error;
}
