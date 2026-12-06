"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { getLocations, MAIN_SHOP, setDeviceLocationId, usableDeviceLocation, type Location } from "@/lib/locations/repository";
import { PAYMENT_METHODS } from "@/lib/sales/repository";
import { addCashMove, closeShift, getOpenShift, getShiftDetail, getShifts, openShift, summarizeShift, type Shift, type ShiftDetail } from "@/lib/shifts/repository";

export default function ShiftsPage() {
  const { currency, formatMoney, formatDate, parseInput, paymentLabel, t, tx } = useLocale();
  const [current, setCurrent] = useState<ShiftDetail | null>(null);
  const [history, setHistory] = useState<Shift[]>([]);
  const [selected, setSelected] = useState<ShiftDetail | null>(null);
  const [openingCash, setOpeningCash] = useState("");
  const [move, setMove] = useState({ direction: "out" as "in" | "out", amount: "", reason: "" });
  const [close, setClose] = useState({ counted: "", note: "" });
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading shifts...", "Memuat shift..."));
  // Each shop has its own till. This device's shop is chosen here or on the POS ("" is the main shop).
  const [locations, setLocations] = useState<Location[]>([]);
  const [locationId, setLocationId] = useState<string | null>(null);

  const load = useCallback(async (message?: Text, place?: string) => {
    try {
      const rows = await getLocations();
      const here = place ?? usableDeviceLocation(rows);
      setLocations(rows);
      setLocationId(here);
      const [open, shifts] = await Promise.all([getOpenShift(here), getShifts()]);
      setCurrent(open ? await getShiftDetail(open.id) : null);
      setHistory(shifts.filter((shift) => shift.closedAt));
      setStatus(message ?? (open ? text("Shift open", "Shift dibuka") : text("No shift open", "Belum ada shift")));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load shifts.", "Gagal memuat shift."));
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
      await load(done, locationId ?? undefined);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  async function handleOpen(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run(text("Opening shift...", "Membuka shift..."), text("Shift opened", "Shift dibuka"), () => openShift(openingCash ? parseInput(openingCash) : 0, locationId ?? MAIN_SHOP))) setOpeningCash("");
  }

  async function handleMove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amount = parseInput(move.amount) * (move.direction === "out" ? -1 : 1);
    if (await run(text("Recording cash...", "Mencatat kas..."), text("Cash recorded", "Kas tercatat"), () => addCashMove(amount, move.reason, locationId ?? MAIN_SHOP))) setMove({ direction: move.direction, amount: "", reason: "" });
  }

  async function handleClose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run(text("Closing shift...", "Menutup shift..."), text("Shift closed", "Shift ditutup"), () => closeShift(parseInput(close.counted), close.note, locationId ?? MAIN_SHOP))) setClose({ counted: "", note: "" });
  }

  function chooseLocation(id: string) {
    setDeviceLocationId(id);
    setSelected(null);
    void load(undefined, id);
  }

  const branches = locations.filter((location) => location.kind === "branch" && location.active);
  const placeName = (id: string | null) => (id ? locations.find((location) => location.id === id)?.name ?? t("Deleted location", "Lokasi terhapus") : t("Main shop", "Toko utama"));

  async function showShift(shift: Shift) {
    try {
      setSelected(await getShiftDetail(shift.id));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load the shift.", "Gagal memuat shift."));
    }
  }

  /** The recap for one shift: payments by method, cash moves and the drawer count. */
  function recap(detail: ShiftDetail) {
    const summary = summarizeShift(detail);
    const closed = detail.shift.closedAt !== null;
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: t("Sales", "Penjualan"), value: String(summary.salesCount), note: formatMoney(summary.salesTotal) },
            { label: t("Money received", "Uang diterima"), value: formatMoney(summary.received), note: summary.refunds > 0 ? t(`all methods · ${formatMoney(summary.refunds)} given back`, `semua metode · ${formatMoney(summary.refunds)} dikembalikan`) : t("all methods", "semua metode") },
            { label: t("Discounts", "Diskon"), value: formatMoney(summary.discounts), note: summary.tax > 0 ? `${t("tax", "pajak")} ${formatMoney(summary.tax)}` : "" },
            { label: t("Not paid yet", "Belum dibayar"), value: formatMoney(summary.unpaid), note: t("pay later", "bayar nanti") },
          ].map((card) => (
            <div className="inset-panel p-3" key={card.label}>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{card.label}</p>
              <p className="mt-1 text-lg font-semibold">{card.value}</p>
              {card.note ? <p className="text-xs text-muted">{card.note}</p> : null}
            </div>
          ))}
        </div>

        <div className="inset-panel overflow-hidden text-sm">
          {PAYMENT_METHODS.filter((method) => summary.byMethod[method]).map((method) => (
            <div className="flex justify-between border-b border-ink/10 px-4 py-2.5 last:border-0" key={method}><span>{paymentLabel(method)}</span><span className="font-semibold">{formatMoney(summary.byMethod[method] ?? 0)}</span></div>
          ))}
          {Object.keys(summary.byMethod).length === 0 ? <p className="px-4 py-3 text-muted">{t("No payments in this shift yet.", "Belum ada pembayaran di shift ini.")}</p> : null}
        </div>

        <div className="inset-panel overflow-hidden text-sm">
          <div className="flex justify-between px-4 py-2.5"><span>{t("Opening cash", "Kas awal")}</span><span>{formatMoney(detail.shift.openingCash)}</span></div>
          <div className="flex justify-between border-t border-ink/10 px-4 py-2.5"><span>+ {t("Cash payments", "Pembayaran tunai")}</span><span>{formatMoney(summary.byMethod.cash ?? 0)}</span></div>
          {detail.cashMoves.map((cashMove) => (
            <div className="flex justify-between border-t border-ink/10 px-4 py-2.5 text-muted" key={cashMove.id}><span>{cashMove.amount > 0 ? "+" : "−"} {cashMove.reason || (cashMove.amount > 0 ? t("Cash in", "Kas masuk") : t("Cash out", "Kas keluar"))}</span><span>{formatMoney(Math.abs(cashMove.amount))}</span></div>
          ))}
          {detail.refunds.filter((refund) => refund.method === "cash").map((refund) => (
            <div className="flex justify-between border-t border-ink/10 px-4 py-2.5 text-muted" key={refund.id}><span>− {t("Refund", "Pengembalian dana")} <Link className="underline underline-offset-2 hover:text-ink" href={`/sales/${refund.saleId}`}>{refund.number}</Link></span><span>{formatMoney(refund.amount)}</span></div>
          ))}
          <div className="flex justify-between border-t border-ink/20 bg-white/60 px-4 py-3 font-semibold"><span>{t("Should be in the drawer", "Seharusnya di laci")}</span><span>{formatMoney(closed ? detail.shift.expectedCash ?? summary.expectedCash : summary.expectedCash)}</span></div>
          {closed ? (
            <>
              <div className="flex justify-between border-t border-ink/10 px-4 py-2.5"><span>{t("Counted", "Dihitung")}</span><span>{formatMoney(detail.shift.countedCash ?? 0)}</span></div>
              <div className={`flex justify-between border-t border-ink/10 px-4 py-3 font-semibold ${summary.difference === null || Math.abs(summary.difference) < 1 ? "text-success" : "text-brand-strong"}`}>
                <span>{summary.difference !== null && summary.difference < -0.5 ? t("Missing", "Kurang") : summary.difference !== null && summary.difference > 0.5 ? t("Extra", "Lebih") : t("Matches", "Cocok")}</span>
                <span>{formatMoney(Math.abs(summary.difference ?? 0))}</span>
              </div>
            </>
          ) : null}
        </div>
        {detail.shift.note ? <p className="text-sm text-muted">{t("Note", "Catatan")}: {detail.shift.note}</p> : null}
      </div>
    );
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Shifts", "Shift kasir")} subtitle={t("Cash drawer and daily recap", "Laci kas dan rekap harian")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{current ? t(`Opened ${formatDate(current.shift.openedAt)}`, `Dibuka ${formatDate(current.shift.openedAt)}`) : t("Start of day", "Awal hari")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{current ? t("Current shift", "Shift berjalan") : t("No shift open", "Belum ada shift")}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {branches.length > 0 ? (
                <label className="flex items-center gap-2 text-sm text-muted">
                  {t("Till at", "Kasir di")}
                  <select className="field px-2 py-1 text-sm font-semibold text-ink outline-none" value={locationId || "main"} onChange={(event) => chooseLocation(event.target.value === "main" ? MAIN_SHOP : event.target.value)}>
                    <option value="main">{t("Main shop", "Toko utama")}</option>
                    {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </select>
                </label>
              ) : null}
              <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
            </div>
          </div>
          {current ? recap(current) : <p className="inset-panel p-6 text-sm leading-6 text-muted">{t("Open a shift with the cash already in the drawer. Every sale and payment taken until you close it is counted here, and closing compares what you count with what should be there.", "Buka shift dengan uang yang sudah ada di laci. Semua penjualan dan pembayaran sampai shift ditutup dihitung di sini, dan saat menutup, hitungan Anda dibandingkan dengan yang seharusnya.")}</p>}

          <h3 className="mt-8 text-xl font-semibold">{t("Past shifts", "Shift sebelumnya")}</h3>
          <div className="mt-3 space-y-2">
            {history.length === 0 ? <p className="text-sm text-muted">{t("No closed shifts yet.", "Belum ada shift yang ditutup.")}</p> : history.map((shift) => {
              const difference = (shift.countedCash ?? 0) - (shift.expectedCash ?? 0);
              return (
                <button className={`inset-panel flex w-full items-center justify-between gap-3 p-3 text-left text-sm hover:bg-white/70 ${selected?.shift.id === shift.id ? "ring-2 ring-brand/40" : ""}`} key={shift.id} onClick={() => void showShift(shift)} type="button">
                  <span>{formatDate(shift.openedAt)}<span className="block text-xs text-muted">{t("closed", "ditutup")} {formatDate(shift.closedAt ?? shift.openedAt, { timeStyle: "short" })}{locations.length > 0 ? ` · ${placeName(shift.locationId)}` : ""}</span></span>
                  <span className={`text-right font-semibold ${Math.abs(difference) < 1 ? "text-success" : "text-brand-strong"}`}>{Math.abs(difference) < 1 ? t("Matches", "Cocok") : `${difference < 0 ? "−" : "+"}${formatMoney(Math.abs(difference))}`}</span>
                </button>
              );
            })}
          </div>
          {selected ? <div className="mt-5"><h3 className="mb-3 font-semibold">{t("Recap", "Rekap")} · {formatDate(selected.shift.openedAt)}</h3>{recap(selected)}</div> : null}
        </section>

        <aside className="h-fit space-y-6 xl:sticky xl:top-24">
          {current ? (
            <>
              <form className="surface p-5 sm:p-6" onSubmit={(event) => void handleMove(event)}>
                <h2 className="text-xl font-semibold">{t("Cash in or out", "Kas masuk / keluar")}</h2>
                <p className="mt-2 text-sm leading-6 text-muted">{t("Change brought in, or cash taken from the drawer to pay for something.", "Uang kembalian ditambahkan, atau uang laci dipakai untuk membayar sesuatu.")}</p>
                <div className="segmented mt-4 flex text-sm" role="group">
                  <button aria-pressed={move.direction === "in"} className="flex-1 px-3 py-2" onClick={() => setMove({ ...move, direction: "in" })} type="button">{t("Cash in", "Kas masuk")}</button>
                  <button aria-pressed={move.direction === "out"} className="flex-1 px-3 py-2" onClick={() => setMove({ ...move, direction: "out" })} type="button">{t("Cash out", "Kas keluar")}</button>
                </div>
                <label className="mt-4 block text-sm font-semibold">{t("Amount", "Jumlah")} ({currency})<input required className="input-field" min="0" step="any" type="number" value={move.amount} onChange={(event) => setMove({ ...move, amount: event.target.value })} /></label>
                <label className="mt-3 block text-sm font-semibold">{t("Reason", "Alasan")}<input className="input-field" placeholder={t("e.g. Bought ice, change from bank", "mis. Beli es, uang kembalian dari bank")} value={move.reason} onChange={(event) => setMove({ ...move, reason: event.target.value })} /></label>
                <button className="secondary-btn mt-4 w-full py-3" disabled={isSaving} type="submit">{t("Record", "Catat")}</button>
              </form>

              <form className="surface p-5 sm:p-6" onSubmit={(event) => void handleClose(event)}>
                <h2 className="text-xl font-semibold">{t("Close shift", "Tutup shift")}</h2>
                <p className="mt-2 text-sm leading-6 text-muted">{t(`Count the cash in the drawer. It should be ${formatMoney(summarizeShift(current).expectedCash)}.`, `Hitung uang di laci. Seharusnya ${formatMoney(summarizeShift(current).expectedCash)}.`)}</p>
                <label className="mt-4 block text-sm font-semibold">{t("Cash counted", "Uang dihitung")} ({currency})<input required className="input-field" min="0" step="any" type="number" value={close.counted} onChange={(event) => setClose({ ...close, counted: event.target.value })} /></label>
                <label className="mt-3 block text-sm font-semibold">{t("Note", "Catatan")}<input className="input-field" value={close.note} onChange={(event) => setClose({ ...close, note: event.target.value })} /></label>
                <button className="primary-btn mt-4 w-full py-3" disabled={isSaving} type="submit">{t("Close shift", "Tutup shift")}</button>
              </form>
            </>
          ) : (
            <form className="surface p-5 sm:p-6" onSubmit={(event) => void handleOpen(event)}>
              <h2 className="text-xl font-semibold">{t("Open shift", "Buka shift")}</h2>
              <label className="mt-4 block text-sm font-semibold">{t("Cash already in the drawer", "Uang yang sudah ada di laci")} ({currency})<input className="input-field" min="0" placeholder="0" step="any" type="number" value={openingCash} onChange={(event) => setOpeningCash(event.target.value)} /></label>
              <button className="primary-btn mt-4 w-full py-3" disabled={isSaving} type="submit">{t("Open shift", "Buka shift")}</button>
            </form>
          )}
        </aside>
      </div>
    </main>
  );
}
