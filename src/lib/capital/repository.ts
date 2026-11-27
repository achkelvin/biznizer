// Owner's capital ("modal usaha"): the owner's own money put into the business, and money
// taken out for personal use. Neither is income or an expense, so neither touches profit.

import { demoCreateCapitalMove, demoDeleteCapitalMove, demoGetCapitalMoves } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type CapitalKind = "deposit" | "withdrawal";

export type CapitalMove = {
  id: string;
  kind: CapitalKind;
  /** Always positive, in rupiah. `kind` says which way it went. */
  amount: number;
  note: string;
  /** YYYY-MM-DD. */
  movedOn: string;
  createdAt: string;
};

export type CapitalInput = Pick<CapitalMove, "kind" | "amount" | "note" | "movedOn">;

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

export async function getCapitalMoves(): Promise<CapitalMove[]> {
  if (isAuthDisabled()) return demoGetCapitalMoves();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("capital_moves").select("id, kind, amount, note, moved_on, created_at").eq("store_id", storeId).order("moved_on", { ascending: false }).order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row) => ({ id: row.id, kind: row.kind, amount: Number(row.amount), note: row.note, movedOn: row.moved_on, createdAt: row.created_at }));
}

export async function createCapitalMove(input: CapitalInput) {
  if (!(input.amount > 0)) throw new Error("Enter an amount above zero.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.movedOn)) throw new Error("Choose a date.");
  const values = { ...input, note: input.note.trim() };
  if (isAuthDisabled()) return demoCreateCapitalMove(values);
  const storeId = requireStore("recording capital");
  const { data: { user } } = await createClient().auth.getUser();
  if (!user) throw new Error("Sign in before recording capital.");
  const { error } = await createClient().from("capital_moves").insert({ store_id: storeId, kind: values.kind, amount: values.amount, note: values.note, moved_on: values.movedOn, created_by: user.id });
  if (error) throw error;
}

export async function deleteCapitalMove(moveId: string) {
  if (isAuthDisabled()) return demoDeleteCapitalMove(moveId);
  const { error } = await createClient().from("capital_moves").delete().eq("store_id", requireStore("deleting capital entries")).eq("id", moveId);
  if (error) throw error;
}

/** Deposits minus withdrawals: how much of the owner's own money is in the business. */
export const capitalBalance = (moves: CapitalMove[]) => moves.reduce((sum, move) => sum + (move.kind === "deposit" ? move.amount : -move.amount), 0);
