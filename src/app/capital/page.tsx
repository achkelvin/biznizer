"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { capitalBalance, createCapitalMove, deleteCapitalMove, getCapitalMoves, type CapitalKind, type CapitalMove } from "@/lib/capital/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { localDateKey } from "@/lib/reports/summary";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const blankForm = () => ({ kind: "deposit" as CapitalKind, amount: "", note: "", movedOn: localDateKey(new Date()) });

export default function CapitalPage() {
  const { currency, formatMoney, formatDate, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [moves, setMoves] = useState<CapitalMove[]>([]);
  const [form, setForm] = useState(blankForm);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading...", "Memuat..."));

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows] = await Promise.all([getCurrentUserRole(), getCapitalMoves()]);
      setRole(currentRole);
      setMoves(rows);
      setStatus(message ?? text(`${rows.length} entries`, `${rows.length} catatan`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load capital.", "Gagal memuat modal."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  async function run(working: Text, done: Text, action: () => Promise<void>) {
    setIsSaving(true);
    setStatus(working);
    try {
      await action();
      await load(done);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run(text("Saving...", "Menyimpan..."), text("Saved", "Tersimpan"), () => createCapitalMove({ kind: form.kind, amount: parseInput(form.amount), note: form.note, movedOn: form.movedOn }))) setForm(blankForm());
  }

  async function handleDelete(move: CapitalMove) {
    setConfirmingDelete(null);
    await run(text("Deleting...", "Menghapus..."), text("Deleted", "Dihapus"), () => deleteCapitalMove(move.id));
  }

  if (role !== "owner") {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Owner's capital", "Modal usaha")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Only the owner can see the owner's capital.", "Hanya pemilik yang bisa melihat modal usaha.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const deposits = moves.filter((move) => move.kind === "deposit").reduce((sum, move) => sum + move.amount, 0);
  const withdrawals = moves.filter((move) => move.kind === "withdrawal").reduce((sum, move) => sum + move.amount, 0);

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Owner's capital", "Modal usaha")} subtitle={t("Your own money in and out of the business", "Uang pribadi masuk dan keluar dari usaha")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              { label: t("Put in", "Setor modal"), value: deposits },
              { label: t("Taken out", "Tarik modal"), value: withdrawals },
              { label: t("Your money in the business", "Modal di usaha"), value: capitalBalance(moves) },
            ].map((card) => <div className="inset-panel p-4" key={card.label}><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{card.label}</p><p className={`mt-1 text-2xl font-semibold ${card.value < 0 ? "text-brand-strong" : ""}`}>{formatMoney(card.value)}</p></div>)}
          </div>
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">{t("History", "Riwayat")}</h2>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>
          <div className="space-y-2">
            {moves.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("Nothing recorded yet.", "Belum ada catatan.")}</p> : moves.map((move) => (
              <div className="inset-panel flex items-center justify-between gap-3 p-4" key={move.id}>
                <div className="min-w-0">
                  <p className="font-semibold">{move.kind === "deposit" ? t("Put in", "Setor modal") : t("Taken out", "Tarik modal")}</p>
                  <p className="truncate text-xs text-muted">{formatDate(`${move.movedOn}T00:00:00`, { dateStyle: "medium" })}{move.note ? ` · ${move.note}` : ""}</p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className={`font-semibold ${move.kind === "deposit" ? "text-success" : "text-brand-strong"}`}>{move.kind === "deposit" ? "+" : "−"}{formatMoney(move.amount)}</span>
                  {confirmingDelete === move.id ? <><button className="text-xs font-semibold text-brand-strong hover:underline" onClick={() => void handleDelete(move)} type="button">{t("Confirm", "Konfirmasi")}</button><button className="text-xs font-semibold text-muted hover:underline" onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button></> : <button className="text-xs font-semibold text-muted hover:underline" onClick={() => setConfirmingDelete(move.id)} type="button">{t("Delete", "Hapus")}</button>}
                </div>
              </div>
            ))}
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold">{t("Record capital", "Catat modal")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("Your own money is not income or an expense, so it does not change profit. Keeping it here shows how much you have put in.", "Uang pribadi bukan pendapatan atau biaya, jadi tidak mengubah laba. Dicatat di sini agar terlihat berapa yang sudah Anda tanam.")}</p>
          <div className="segmented mt-5 flex text-sm" role="group">
            <button aria-pressed={form.kind === "deposit"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, kind: "deposit" })} type="button">{t("Put in", "Setor")}</button>
            <button aria-pressed={form.kind === "withdrawal"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, kind: "withdrawal" })} type="button">{t("Take out", "Tarik")}</button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <label className="block text-sm font-semibold">{t("Amount", "Jumlah")} ({currency})<input required className="input-field" min="0" step="any" type="number" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label>
            <label className="block text-sm font-semibold">{t("Date", "Tanggal")}<input required className="input-field" type="date" value={form.movedOn} onChange={(event) => setForm({ ...form, movedOn: event.target.value })} /></label>
          </div>
          <label className="mt-3 block text-sm font-semibold">{t("Note", "Catatan")}<input className="input-field" value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></label>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{t("Save", "Simpan")}</button>
        </form>
      </div>
    </main>
  );
}
