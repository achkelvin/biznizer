"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { localDateKey } from "@/lib/reports/summary";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/sales/repository";
import { DEFAULT_SETTINGS, getStoreSettings, type StoreSettings } from "@/lib/settings/repository";
import { absenceDeductionOf, deletePayrollRun, getPayrollRuns, monthRange, netPay, payPayrollRun, savePayrollRun, undoPayrollPayment, workOutPayslip, type PayrollRun, type Payslip } from "@/lib/staff/payroll";
import { getAttendance, getSalesByUser, getStaff, type Attendance, type Staff } from "@/lib/staff/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { whatsappLink } from "@/lib/whatsapp";

/** One line of the payroll on screen: the worked-out part, plus what the owner types. */
type Row = { slip: Payslip; absence: number; bonus: string; other: string; note: string };

export default function PayrollPage() {
  const { currency, formatMoney, formatDate, convertInput, parseInput, paymentLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [period, setPeriod] = useState("");
  const [staff, setStaff] = useState<Staff[]>([]);
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [attendance, setAttendance] = useState<Attendance[]>([]);
  const [sales, setSales] = useState<Record<string, number>>({});
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [rows, setRows] = useState<Row[]>([]);
  const [payForm, setPayForm] = useState<{ paidOn: string; method: PaymentMethod } | null>(null);
  const [confirming, setConfirming] = useState<"undo" | "delete" | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [status, setStatus] = useState<Text>(text("Loading payroll...", "Memuat penggajian..."));
  const [isSaving, setIsSaving] = useState(false);

  // A stored amount (rupiah) as the text in a money box, in the chosen currency. Loading uses it
  // through a ref, so the exchange rate arriving does not reload the page and lose what was typed.
  const money = (value: number) => (value ? String(Number(convertInput(value).toFixed(currency === "IDR" ? 0 : 2))) : "");
  const toInput = useRef(money);
  useEffect(() => {
    toInput.current = money;
  });

  const load = useCallback(async (month: string, message?: Text) => {
    try {
      const { from, to } = monthRange(month);
      const [currentRole, people, allRuns, records, salesByUser, storeSettings] = await Promise.all([getCurrentUserRole(), getStaff(), getPayrollRuns(), getAttendance(from, to), getSalesByUser(from, to), getStoreSettings()]);
      setRole(currentRole);
      setStaff(people);
      setRuns(allRuns);
      setAttendance(records);
      setSales(salesByUser);
      setSettings(storeSettings);
      const run = allRuns.find((row) => row.period === month);
      const money = toInput.current;
      if (run) {
        // A saved run: split its deductions back into absence and what was typed in.
        setRows(run.slips.map((slip) => {
          const person = people.find((row) => row.id === slip.staffId);
          const absence = Math.min(slip.deductions, absenceDeductionOf(person?.pay ?? null, slip.daysAbsent));
          return { slip: { ...slip, bonus: 0, deductions: absence }, absence, bonus: money(slip.bonus), other: money(slip.deductions - absence), note: slip.note };
        }));
      } else {
        setRows(people.filter((person) => person.active && person.pay).map((person) => {
          const slip = workOutPayslip(person, person.pay!, records, person.userId ? salesByUser[person.userId] ?? 0 : 0);
          return { slip, absence: slip.deductions, bonus: "", other: "", note: "" };
        }));
      }
      setPayForm(null);
      setConfirming(null);
      setViewing(null);
      setStatus(message ?? (run ? (run.status === "paid" ? text("Paid", "Sudah dibayar") : text("Draft saved", "Draf tersimpan")) : text("Worked out from attendance and sales. Not saved yet.", "Dihitung dari absensi dan penjualan. Belum disimpan.")));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load payroll.", "Gagal memuat penggajian."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => {
      const month = localDateKey(new Date()).slice(0, 7);
      setPeriod(month);
      void load(month);
    }, 0);
    return () => window.clearTimeout(task);
  }, [load]);

  if (role !== "owner") {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Payroll", "Penggajian")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Pay is for the owner only.", "Gaji hanya untuk pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const run = runs.find((row) => row.period === period) ?? null;
  const paid = run?.status === "paid";
  const toRupiah = (value: string) => (value.trim() === "" ? 0 : Math.max(0, Math.round(parseInput(value))));
  const finalSlip = (row: Row): Payslip => {
    const slip = { ...row.slip, bonus: toRupiah(row.bonus), deductions: row.absence + toRupiah(row.other), note: row.note.trim() };
    return { ...slip, net: netPay(slip) };
  };
  const slips = rows.map(finalSlip);
  const totalNet = slips.reduce((sum, slip) => sum + slip.net, 0);
  const monthTitle = period ? formatDate(`${period}-01T00:00:00`, { month: "long", year: "numeric" }) : "";
  const dateText = (key: string) => formatDate(`${key}T00:00:00`, { dateStyle: "medium" });
  const updateRow = (index: number, changes: Partial<Row>) => setRows(rows.map((row, position) => (position === index ? { ...row, ...changes } : row)));

  /** Works the run out again from the latest attendance and sales, keeping what was typed in. */
  function recalculate() {
    const typed = new Map(rows.map((row) => [row.slip.staffId, row]));
    setRows(staff.filter((person) => person.active && person.pay).map((person) => {
      const slip = workOutPayslip(person, person.pay!, attendance, person.userId ? sales[person.userId] ?? 0 : 0);
      const kept = typed.get(person.id);
      return { slip, absence: slip.deductions, bonus: kept?.bonus ?? "", other: kept?.other ?? "", note: kept?.note ?? "" };
    }));
    setStatus(text("Worked out again. Save to keep it.", "Sudah dihitung ulang. Simpan untuk menyimpannya."));
  }

  async function act(working: Text, done: Text, action: () => Promise<unknown>) {
    setIsSaving(true);
    setStatus(working);
    try {
      await action();
      await load(period, done);
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
    } finally {
      setIsSaving(false);
    }
  }

  const save = () => act(text("Saving...", "Menyimpan..."), text("Draft saved", "Draf tersimpan"), () => savePayrollRun(period, slips));
  const pay = () => payForm && act(text("Paying...", "Membayar..."), text(`Paid. ${slips.filter((slip) => slip.net > 0).length} salary expenses recorded.`, `Dibayar. ${slips.filter((slip) => slip.net > 0).length} biaya gaji tercatat.`), async () => {
    const runId = await savePayrollRun(period, slips);
    await payPayrollRun(runId, payForm.paidOn, payForm.method);
  });

  const businessName = settings.invoiceHeader.split("\n")[0]?.trim() ?? "";
  const shown = viewing !== null ? slips[viewing] : null;
  const shownPerson = shown ? staff.find((person) => person.id === shown.staffId) : undefined;
  const slipLines = (slip: Payslip) => [
    [t("Base pay", "Gaji pokok"), slip.base],
    [t("Allowance", "Tunjangan"), slip.allowance],
    [t(`Overtime (${slip.overtimeHours} h)`, `Lembur (${slip.overtimeHours} jam)`), slip.overtime],
    [t(`Commission (sales ${formatMoney(slip.salesTotal)})`, `Komisi (penjualan ${formatMoney(slip.salesTotal)})`), slip.commission],
    [t("Bonus", "Bonus"), slip.bonus],
  ].filter(([, value]) => Number(value) > 0) as Array<[string, number]>;
  const slipMessage = (slip: Payslip) => [
    `${t("Payslip", "Slip gaji")} ${monthTitle}${businessName ? ` · ${businessName}` : ""}`,
    slip.staffName,
    t(`Days worked ${slip.daysWorked}, paid leave ${slip.paidLeaveDays}, absent ${slip.daysAbsent}`, `Hari kerja ${slip.daysWorked}, cuti/izin/sakit ${slip.paidLeaveDays}, alpa ${slip.daysAbsent}`),
    "",
    ...slipLines(slip).map(([label, value]) => `${label}: ${formatMoney(value)}`),
    slip.deductions > 0 ? `${t("Deductions", "Potongan")}: -${formatMoney(slip.deductions)}` : null,
    `${t("Take-home pay", "Gaji diterima")}: ${formatMoney(slip.net)}`,
    run?.paidOn ? t(`Paid on ${dateText(run.paidOn)} by ${paymentLabel(run.paymentMethod ?? "cash")}`, `Dibayar ${dateText(run.paidOn)} lewat ${paymentLabel(run.paymentMethod ?? "cash")}`) : null,
    slip.note ? `\n${slip.note}` : null,
  ].filter((line) => line !== null).join("\n");

  const input = "field w-24 px-2 py-1 text-right text-xs outline-none disabled:opacity-60";

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav right={<><Link className="nav-link" href="/staff">{t("Staff", "Karyawan")}</Link><Link className="nav-link" href="/attendance">{t("Attendance", "Absensi")}</Link></>} subtitle={t("Monthly pay worked out from attendance and sales", "Gaji bulanan dihitung dari absensi dan penjualan")} title={t("Payroll", "Penggajian")} />

      <div className="mx-auto max-w-7xl space-y-6 p-6 sm:p-10">
        <section className={`surface p-5 sm:p-6 ${shown ? "no-print" : ""}`}>
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-sm font-semibold">{t("Month", "Bulan")}<input className="field mt-1 block px-3 py-2 text-sm outline-none" type="month" value={period} onChange={(event) => { if (event.target.value) { setPeriod(event.target.value); void load(event.target.value); } }} /></label>
              <div>
                <h2 className="text-2xl font-semibold tracking-tight">{monthTitle}</h2>
                <p className="text-xs text-muted">{paid && run?.paidOn ? t(`Paid on ${dateText(run.paidOn)} by ${paymentLabel(run.paymentMethod ?? "cash")}`, `Dibayar ${dateText(run.paidOn)} lewat ${paymentLabel(run.paymentMethod ?? "cash")}`) : run ? t("Draft, not paid yet", "Draf, belum dibayar") : t("Not saved yet", "Belum disimpan")}</p>
              </div>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          {rows.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("Nobody to pay. Add staff and their pay on the Staff page.", "Tidak ada yang dibayar. Tambahkan karyawan dan gajinya di halaman Karyawan.")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href="/staff">{t("Staff", "Karyawan")}</Link></p> : (
            <div className="inset-panel overflow-x-auto">
              <table className="w-full min-w-[1040px] text-xs">
                <thead>
                  <tr className="border-b border-ink/10 bg-white/40 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-muted">
                    <th className="px-3 py-2.5" scope="col">{t("Staff", "Karyawan")}</th>
                    <th className="px-2 py-2.5 text-right" scope="col">{t("Worked / leave / absent", "Kerja / cuti / alpa")}</th>
                    <th className="px-2 py-2.5 text-right" scope="col">{t("Base", "Pokok")}</th>
                    <th className="px-2 py-2.5 text-right" scope="col">{t("Allowance", "Tunjangan")}</th>
                    <th className="px-2 py-2.5 text-right" scope="col">{t("Overtime", "Lembur")}</th>
                    <th className="px-2 py-2.5 text-right" scope="col">{t("Commission", "Komisi")}</th>
                    <th className="px-2 py-2.5 text-right" scope="col">Bonus ({currency})</th>
                    <th className="px-2 py-2.5 text-right" scope="col">{t("Deductions", "Potongan")} ({currency})</th>
                    <th className="px-3 py-2.5 text-right" scope="col">{t("Take-home", "Diterima")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => {
                    const slip = slips[index];
                    return (
                      <tr className="border-b border-ink/10 last:border-0" key={`${row.slip.staffId}-${index}`}>
                        <td className="px-3 py-2"><button className="text-left font-semibold text-ink underline-offset-2 hover:underline" onClick={() => setViewing(index)} type="button">{slip.staffName}</button><p className="text-[11px] text-muted">{t("payslip", "slip gaji")} →</p></td>
                        <td className="px-2 py-2 text-right">{slip.daysWorked} / {slip.paidLeaveDays} / <span className={slip.daysAbsent ? "font-semibold text-brand-strong" : ""}>{slip.daysAbsent}</span></td>
                        <td className="px-2 py-2 text-right">{formatMoney(slip.base)}</td>
                        <td className="px-2 py-2 text-right">{formatMoney(slip.allowance)}</td>
                        <td className="px-2 py-2 text-right">{formatMoney(slip.overtime)}{slip.overtimeHours ? <p className="text-[11px] text-muted">{slip.overtimeHours} {t("h", "jam")}</p> : null}</td>
                        <td className="px-2 py-2 text-right">{formatMoney(slip.commission)}{slip.salesTotal ? <p className="text-[11px] text-muted">{t("of", "dari")} {formatMoney(slip.salesTotal)}</p> : null}</td>
                        <td className="px-2 py-2 text-right"><label className="sr-only" htmlFor={`bonus-${index}`}>{t(`Bonus for ${slip.staffName}`, `Bonus ${slip.staffName}`)}</label><input className={input} disabled={paid} id={`bonus-${index}`} min="0" placeholder="0" step="any" type="number" value={row.bonus} onChange={(event) => updateRow(index, { bonus: event.target.value })} /></td>
                        <td className="px-2 py-2 text-right">
                          <label className="sr-only" htmlFor={`other-${index}`}>{t(`Other deductions for ${slip.staffName}`, `Potongan lain ${slip.staffName}`)}</label>
                          <input className={input} disabled={paid} id={`other-${index}`} min="0" placeholder="0" step="any" type="number" value={row.other} onChange={(event) => updateRow(index, { other: event.target.value })} />
                          {row.absence ? <p className="mt-0.5 text-[11px] text-brand-strong">+ {formatMoney(row.absence)} {t("absence", "alpa")}</p> : null}
                        </td>
                        <td className="px-3 py-2 text-right text-sm font-semibold">{formatMoney(slip.net)}</td>
                      </tr>
                    );
                  })}
                  <tr className="font-semibold"><td className="px-3 py-2.5" colSpan={8}>{t("Total to pay", "Total dibayar")}</td><td className="px-3 py-2.5 text-right text-sm">{formatMoney(totalNet)}</td></tr>
                </tbody>
              </table>
            </div>
          )}

          {rows.length > 0 ? (
            <div className="mt-4 space-y-3">
              {paid ? (
                <div className="flex flex-wrap items-center gap-2">
                  {confirming === "undo" ? (
                    <div className="rounded-2xl border border-danger-line bg-danger-soft p-3 text-sm">
                      <p>{t("Undo the payment? The salary expenses it recorded are deleted, and the payroll goes back to draft.", "Batalkan pembayaran? Biaya gaji yang tercatat dihapus, dan penggajian kembali menjadi draf.")}</p>
                      <div className="mt-2 flex gap-2"><button className="rounded-xl bg-brand-strong px-3 py-2 text-xs font-semibold text-white hover:bg-ink" disabled={isSaving} onClick={() => void act(text("Undoing...", "Membatalkan..."), text("Payment undone. Back to draft.", "Pembayaran dibatalkan. Kembali ke draf."), () => undoPayrollPayment(run!.id))} type="button">{t("Undo payment", "Batalkan pembayaran")}</button><button className="secondary-btn px-3 py-2 text-xs" onClick={() => setConfirming(null)} type="button">{t("Cancel", "Batal")}</button></div>
                    </div>
                  ) : <button className="secondary-btn px-4 py-2.5 text-sm" onClick={() => setConfirming("undo")} type="button">{t("Undo payment", "Batalkan pembayaran")}</button>}
                  <Link className="nav-link text-sm" href="/expenses">{t("See the salary expenses", "Lihat biaya gaji")} →</Link>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <button className="secondary-btn px-4 py-2.5 text-sm" disabled={isSaving} onClick={() => void save()} type="button">{t("Save draft", "Simpan draf")}</button>
                    <button className="secondary-btn px-4 py-2.5 text-sm" onClick={recalculate} type="button">{t("Work out again from attendance", "Hitung ulang dari absensi")}</button>
                    {!payForm ? <button className="primary-btn px-4 py-2.5 text-sm" disabled={totalNet <= 0} onClick={() => setPayForm({ paidOn: localDateKey(new Date()), method: "transfer" })} type="button">{t("Pay everyone", "Bayar semua")}</button> : null}
                    {run ? (confirming === "delete" ? <><button className="rounded-xl bg-brand-strong px-3 py-2 text-xs font-semibold text-white hover:bg-ink" disabled={isSaving} onClick={() => void act(text("Deleting...", "Menghapus..."), text("Draft deleted", "Draf dihapus"), () => deletePayrollRun(run.id))} type="button">{t("Delete the draft", "Hapus draf")}</button><button className="secondary-btn px-3 py-2 text-xs" onClick={() => setConfirming(null)} type="button">{t("Cancel", "Batal")}</button></> : <button className="rounded-lg px-3 py-2 text-xs font-semibold text-brand-strong hover:bg-danger-soft" onClick={() => setConfirming("delete")} type="button">{t("Delete draft", "Hapus draf")}</button>) : null}
                  </div>
                  {payForm ? (
                    <div className="rounded-2xl border border-danger-line bg-danger-soft p-4 text-sm">
                      <p>{t(`Pay ${formatMoney(totalNet)} to ${slips.filter((slip) => slip.net > 0).length} people? Each payslip becomes a Salaries expense, so it shows in Expenses, the reports and the books.`, `Bayar ${formatMoney(totalNet)} ke ${slips.filter((slip) => slip.net > 0).length} orang? Tiap slip menjadi biaya Gaji, sehingga tampil di Biaya, laporan, dan pembukuan.`)}</p>
                      <div className="mt-3 flex flex-wrap items-end gap-2">
                        <label className="text-xs font-semibold">{t("Paid on", "Tanggal bayar")}<input className="field mt-1 block px-2 py-1.5 text-sm outline-none" type="date" value={payForm.paidOn} onChange={(event) => setPayForm({ ...payForm, paidOn: event.target.value })} /></label>
                        <label className="text-xs font-semibold">{t("Paid with", "Dibayar dengan")}<select className="field mt-1 block px-2 py-1.5 text-sm outline-none" value={payForm.method} onChange={(event) => setPayForm({ ...payForm, method: event.target.value as PaymentMethod })}>{PAYMENT_METHODS.map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}</select></label>
                        <button className="primary-btn px-4 py-2 text-sm" disabled={isSaving || !payForm.paidOn} onClick={() => void pay()} type="button">{t("Pay now", "Bayar sekarang")}</button>
                        <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setPayForm(null)} type="button">{t("Cancel", "Batal")}</button>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
              <p className="text-xs leading-5 text-muted">{t("Monthly staff get their salary; daily staff get their day rate for each day worked. Sick, permission and leave days are paid for monthly staff. Commission counts sales rung up under their login, before tax. Use Deductions for anything else, like a cash advance being paid back.", "Karyawan bulanan mendapat gaji bulanan; karyawan harian mendapat upah per hari kerja. Sakit, izin, dan cuti tetap dibayar untuk karyawan bulanan. Komisi dari penjualan dengan login mereka, sebelum pajak. Pakai Potongan untuk hal lain, seperti cicilan kasbon.")}</p>
            </div>
          ) : null}
        </section>

        {shown ? (
          <section className="surface mx-auto max-w-xl p-6 sm:p-8">
            <div className="flex items-start justify-between gap-4 border-b border-ink/10 pb-4">
              <div>
                {businessName ? <p className="font-semibold">{businessName}</p> : null}
                <p className="text-2xl font-semibold tracking-tight">{t("Payslip", "Slip gaji")}</p>
                <p className="text-sm text-muted">{monthTitle}</p>
              </div>
              <div className="text-right text-sm">
                <p className="font-semibold">{shown.staffName}</p>
                <p className="text-muted">{shownPerson?.position ?? ""}</p>
              </div>
            </div>
            <p className="py-3 text-xs text-muted">{t(`Days worked ${shown.daysWorked} · paid leave ${shown.paidLeaveDays} · absent ${shown.daysAbsent} · overtime ${shown.overtimeHours} h`, `Hari kerja ${shown.daysWorked} · cuti/izin/sakit ${shown.paidLeaveDays} · alpa ${shown.daysAbsent} · lembur ${shown.overtimeHours} jam`)}</p>
            <dl className="space-y-1.5 text-sm">
              {slipLines(shown).map(([label, value]) => <div className="flex justify-between gap-4" key={label}><dt>{label}</dt><dd>{formatMoney(value)}</dd></div>)}
              {shown.deductions > 0 ? <div className="flex justify-between gap-4 text-brand-strong"><dt>{t("Deductions", "Potongan")}</dt><dd>−{formatMoney(shown.deductions)}</dd></div> : null}
              <div className="flex justify-between gap-4 border-t border-ink/15 pt-2 text-lg font-semibold"><dt>{t("Take-home pay", "Gaji diterima")}</dt><dd>{formatMoney(shown.net)}</dd></div>
            </dl>
            {shown.note ? <p className="mt-3 text-sm text-muted">{shown.note}</p> : null}
            {paid && run?.paidOn ? <p className="mt-3 text-xs text-muted">{t(`Paid on ${dateText(run.paidOn)} by ${paymentLabel(run.paymentMethod ?? "cash")}`, `Dibayar ${dateText(run.paidOn)} lewat ${paymentLabel(run.paymentMethod ?? "cash")}`)}</p> : <p className="mt-3 text-xs font-semibold text-brand-strong">{t("Not paid yet", "Belum dibayar")}</p>}
            {!paid && viewing !== null ? <label className="no-print mt-4 block text-xs font-semibold">{t("Note on the payslip", "Catatan di slip")}<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" value={rows[viewing]?.note ?? ""} onChange={(event) => updateRow(viewing, { note: event.target.value })} /></label> : null}
            <div className="no-print mt-5 flex flex-wrap gap-2">
              <button className="secondary-btn px-4 py-2 text-sm" onClick={() => window.print()} type="button">{t("Print", "Cetak")}</button>
              <a className="secondary-btn inline-flex items-center px-4 py-2 text-sm" href={whatsappLink(shownPerson?.phone, slipMessage(shown))} rel="noopener noreferrer" target="_blank">{shownPerson?.phone ? t(`Send to ${shown.staffName} on WhatsApp`, `Kirim ke ${shown.staffName} lewat WhatsApp`) : t("Share on WhatsApp", "Bagikan lewat WhatsApp")}</a>
              <button className="rounded-lg px-3 py-2 text-sm font-semibold text-muted hover:bg-white/70" onClick={() => setViewing(null)} type="button">{t("Close", "Tutup")}</button>
            </div>
          </section>
        ) : null}

        {runs.length > 0 ? (
          <section className={`surface p-5 sm:p-6 ${shown ? "no-print" : ""}`}>
            <h2 className="text-lg font-semibold">{t("Payroll by month", "Penggajian per bulan")}</h2>
            <div className="mt-3 space-y-1.5">
              {runs.map((row) => (
                <button className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition ${row.period === period ? "bg-white/70" : "hover:bg-white/60"}`} key={row.id} onClick={() => { setPeriod(row.period); void load(row.period); }} type="button">
                  <span className="font-semibold">{formatDate(`${row.period}-01T00:00:00`, { month: "long", year: "numeric" })}</span>
                  <span className="flex items-center gap-3"><span className="text-muted">{formatMoney(row.slips.reduce((sum, slip) => sum + slip.net, 0))}</span><span className={`pill text-xs ${row.status === "paid" ? "bg-success-soft text-success" : "bg-brand-soft text-brand-strong"}`}>{row.status === "paid" ? t("Paid", "Dibayar") : t("Draft", "Draf")}</span></span>
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  );
}
