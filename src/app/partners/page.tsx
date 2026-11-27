"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { createPartner, deletePartner, getPartnerPayouts, getPartners, getPartnerSales, partnerOwed, partnerStats, payPartner, undoPartnerPayout, updatePartner, type CommissionKind, type Partner, type PartnerPayout, type PartnerSale } from "@/lib/partners/repository";
import { localDateKey } from "@/lib/reports/summary";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/sales/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { whatsappLink } from "@/lib/whatsapp";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyForm = { name: "", phone: "", commissionKind: "percent" as CommissionKind, commissionValue: "", active: true, note: "" };

type Period = "this_month" | "last_month" | "this_year" | "all";
type PayForm = { partnerId: string; amount: string; method: PaymentMethod; paidOn: string; note: string };

/** First and last day of a period, YYYY-MM-DD, or null for all time. Day 31 is fine as an upper bound for any month. */
function periodRange(period: Period, today: string): { from: string; to: string } | null {
  if (period === "all" || !today) return null;
  const [year, month] = today.split("-").map(Number);
  const pad = (value: number) => String(value).padStart(2, "0");
  if (period === "this_year") return { from: `${year}-01-01`, to: `${year}-12-31` };
  if (period === "this_month") return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-31` };
  const lastYear = month === 1 ? year - 1 : year;
  const lastMonth = month === 1 ? 12 : month - 1;
  return { from: `${lastYear}-${pad(lastMonth)}-01`, to: `${lastYear}-${pad(lastMonth)}-31` };
}

export default function PartnersPage() {
  const { currency, formatMoney, formatDate, convertInput, parseInput, paymentLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [partners, setPartners] = useState<Partner[]>([]);
  const [sales, setSales] = useState<PartnerSale[]>([]);
  const [payouts, setPayouts] = useState<PartnerPayout[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [confirmingUndo, setConfirmingUndo] = useState<string | null>(null);
  const [paying, setPaying] = useState<PayForm | null>(null);
  const [period, setPeriod] = useState<Period>("this_month");
  const [today, setToday] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading partners...", "Memuat rekanan..."));

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, partnerRows, saleRows, payoutRows] = await Promise.all([getCurrentUserRole(), getPartners(), getPartnerSales(), getPartnerPayouts()]);
      setRole(currentRole);
      setPartners(partnerRows);
      setSales(saleRows);
      setPayouts(payoutRows);
      setToday(localDateKey(new Date()));
      const active = partnerRows.filter((partner) => partner.active).length;
      setStatus(message ?? text(`${active} active · ${partnerRows.length} in all`, `${active} aktif · ${partnerRows.length} total`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load partners.", "Gagal memuat rekanan."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  /** A stored amount (rupiah) as the text in a money box, in the chosen currency. */
  const money = (value: number) => (value ? String(Number(convertInput(value).toFixed(currency === "IDR" ? 0 : 2))) : "");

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

  function startEdit(partner: Partner) {
    setConfirmingDelete(null);
    setEditingId(partner.id);
    setForm({ name: partner.name, phone: partner.phone, commissionKind: partner.commissionKind, commissionValue: partner.commissionKind === "percent" ? String(partner.commissionValue) : money(partner.commissionValue), active: partner.active, note: partner.note });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { name: form.name, phone: form.phone, commissionKind: form.commissionKind, commissionValue: form.commissionKind === "percent" ? Number(form.commissionValue) || 0 : form.commissionValue ? parseInput(form.commissionValue) : 0, active: form.active, note: form.note };
    const name = form.name.trim();
    const saved = editingId
      ? await run(text("Saving partner...", "Menyimpan rekanan..."), text(`${name} updated`, `${name} diperbarui`), () => updatePartner(editingId, input))
      : await run(text("Adding partner...", "Menambah rekanan..."), text(`${name} added`, `${name} ditambahkan`), () => createPartner(input));
    if (saved) cancelEdit();
  }

  async function handleDelete(partner: Partner) {
    setConfirmingDelete(null);
    if (await run(text("Deleting partner...", "Menghapus rekanan..."), text(`${partner.name} deleted`, `${partner.name} dihapus`), () => deletePartner(partner.id)) && editingId === partner.id) cancelEdit();
  }

  async function handlePay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!paying) return;
    const partner = partners.find((row) => row.id === paying.partnerId);
    const amount = paying.amount ? parseInput(paying.amount) : 0;
    const paid = await run(text("Recording payment...", "Mencatat pembayaran..."), text(`Paid ${formatMoney(amount)} to ${partner?.name ?? "the partner"}`, `Dibayar ${formatMoney(amount)} ke ${partner?.name ?? "rekanan"}`), () => payPartner({ partnerId: paying.partnerId, amount, method: paying.method, paidOn: paying.paidOn, note: paying.note }));
    if (paid) setPaying(null);
  }

  async function handleUndo(payout: PartnerPayout) {
    setConfirmingUndo(null);
    await run(text("Taking the payment back...", "Membatalkan pembayaran..."), text("Payment taken back, with its expense", "Pembayaran dibatalkan beserta biayanya"), () => undoPartnerPayout(payout.id));
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Partners", "Rekanan")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Partners and their commission are managed by managers and owners. Cashiers choose the partner at the POS.", "Rekanan dan komisinya diatur oleh manajer dan pemilik. Kasir memilih rekanan di kasir.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const range = periodRange(period, today);
  const inPeriod = range ? sales.filter((sale) => { const day = localDateKey(new Date(sale.createdAt)); return day >= range.from && day <= range.to; }) : sales;
  const stats = partnerStats(inPeriod);
  const owed = partnerOwed(sales, payouts);
  const totals = {
    sales: inPeriod.length,
    spent: inPeriod.reduce((sum, sale) => sum + sale.spent, 0),
    commission: inPeriod.reduce((sum, sale) => sum + sale.commission, 0),
    owed: Array.from(owed.values()).reduce((sum, value) => sum + Math.max(0, value), 0),
  };
  const periodLabels: Record<Period, string> = { this_month: t("This month", "Bulan ini"), last_month: t("Last month", "Bulan lalu"), this_year: t("This year", "Tahun ini"), all: t("All time", "Semua") };
  const ruleLabel = (partner: Pick<Partner, "commissionKind" | "commissionValue">) => (partner.commissionKind === "percent" ? t(`${partner.commissionValue}% of each sale`, `${partner.commissionValue}% tiap penjualan`) : t(`${formatMoney(partner.commissionValue)} per sale`, `${formatMoney(partner.commissionValue)} per penjualan`));
  const shownDate = (key: string) => formatDate(`${key}T00:00:00`, { dateStyle: "medium" });
  const nameOf = (id: string) => partners.find((partner) => partner.id === id)?.name ?? t("Deleted partner", "Rekanan terhapus");

  const statement = (partner: Partner) => {
    const row = stats.get(partner.id) ?? { sales: 0, spent: 0, commission: 0 };
    const left = Math.max(0, owed.get(partner.id) ?? 0);
    const when = periodLabels[period].toLowerCase();
    return t(
      `Hi ${partner.name}, your commission (${when}): ${row.sales} ${row.sales === 1 ? "sale" : "sales"} worth ${formatMoney(row.spent)}, commission ${formatMoney(row.commission)}. Still to be paid to you: ${formatMoney(left)}. Thank you!`,
      `Halo ${partner.name}, komisi Anda (${when}): ${row.sales} penjualan senilai ${formatMoney(row.spent)}, komisi ${formatMoney(row.commission)}. Belum dibayarkan: ${formatMoney(left)}. Terima kasih!`,
    );
  };

  const payingPartner = paying ? partners.find((partner) => partner.id === paying.partnerId) : undefined;
  const payingOwed = paying ? Math.max(0, owed.get(paying.partnerId) ?? 0) : 0;
  const formValue = form.commissionKind === "percent" ? Number(form.commissionValue) || 0 : form.commissionValue ? parseInput(form.commissionValue) : 0;

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Partners", "Rekanan")} subtitle={t("Who brings sales, and the commission they earn", "Rekanan yang membawa penjualan dan komisinya")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Commission", "Komisi")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Partners", "Rekanan")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>
          <p className="mb-5 max-w-2xl text-sm leading-6 text-muted">{t("A partner is a salon, reseller, influencer or anyone who sends you customers. The cashier picks the partner at the POS, and the partner earns a commission on that sale: a share of what was spent before tax, or a fixed amount. Paying them records a Partner commissions expense.", "Rekanan adalah salon, reseller, influencer, atau siapa pun yang membawa pelanggan. Kasir memilih rekanan di kasir, lalu rekanan mendapat komisi dari penjualan itu: persentase dari belanja sebelum pajak, atau nominal tetap. Pembayaran komisi dicatat sebagai biaya Komisi rekanan.")}</p>

          <div className="segmented mb-5 flex flex-wrap text-sm" role="group" aria-label={t("Period", "Periode")}>
            {(Object.keys(periodLabels) as Period[]).map((key) => <button aria-pressed={period === key} className="flex-1 px-3 py-2" key={key} onClick={() => setPeriod(key)} type="button">{periodLabels[key]}</button>)}
          </div>

          <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="inset-panel p-4"><p className="text-xs font-semibold text-muted">{t("Sales brought", "Penjualan dibawa")}</p><p className="mt-1 text-xl font-semibold">{totals.sales} · {formatMoney(totals.spent)}</p></div>
            <div className="inset-panel p-4"><p className="text-xs font-semibold text-muted">{t("Commission earned", "Komisi didapat")}</p><p className="mt-1 text-xl font-semibold">{formatMoney(totals.commission)}</p></div>
            <div className="inset-panel p-4"><p className="text-xs font-semibold text-muted">{t("Still to pay (all time)", "Belum dibayar (semua)")}</p><p className={`mt-1 text-xl font-semibold ${totals.owed > 0 ? "text-brand-strong" : ""}`}>{formatMoney(totals.owed)}</p></div>
          </div>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[760px]">
              <div className="grid grid-cols-[minmax(170px,1fr)_60px_120px_110px_110px_190px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Partner", "Rekanan")}</span>
                <span className="text-right">{t("Sales", "Transaksi")}</span>
                <span className="text-right">{t("Brought in", "Nilai belanja")}</span>
                <span className="text-right">{t("Commission", "Komisi")}</span>
                <span className="text-right">{t("Still owed", "Belum dibayar")}</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              {partners.length === 0 ? <p className="p-8 text-sm text-muted">{t("No partners yet. Add one with the form.", "Belum ada rekanan. Tambahkan lewat formulir.")}</p> : partners.map((partner) => {
                const row = stats.get(partner.id) ?? { sales: 0, spent: 0, commission: 0 };
                const left = Math.max(0, owed.get(partner.id) ?? 0);
                return (
                  <div className={`grid grid-cols-[minmax(170px,1fr)_60px_120px_110px_110px_190px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === partner.id || paying?.partnerId === partner.id ? "bg-white/70" : ""}`} key={partner.id}>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">{partner.name}{partner.active ? null : <span className="ml-2 text-xs font-semibold text-brand-strong">{t("Off", "Nonaktif")}</span>}</p>
                      <p className="mt-1 truncate text-xs text-muted">{ruleLabel(partner)}{partner.phone ? ` · ${partner.phone}` : ""}</p>
                    </div>
                    <span className="text-right text-sm">{row.sales}</span>
                    <span className="text-right text-sm">{formatMoney(row.spent)}</span>
                    <span className="text-right text-sm font-semibold">{formatMoney(row.commission)}</span>
                    <span className={`text-right text-sm font-semibold ${left > 0 ? "text-brand-strong" : "text-muted"}`}>{formatMoney(left)}</span>
                    <div className="flex flex-wrap justify-end gap-1">
                      {confirmingDelete === partner.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(partner)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          {left > 0 ? <button aria-label={t(`Pay ${partner.name}`, `Bayar ${partner.name}`)} className={`${rowActionClass} bg-brand-soft text-brand-strong hover:bg-white/70`} onClick={() => setPaying({ partnerId: partner.id, amount: money(left), method: "transfer", paidOn: today, note: "" })} type="button">{t("Pay", "Bayar")}</button> : null}
                          {partner.phone ? <a aria-label={t(`Send ${partner.name} their commission on WhatsApp`, `Kirim komisi ke ${partner.name} lewat WhatsApp`)} className={`${rowActionClass} text-ink hover:bg-white/70`} href={whatsappLink(partner.phone, statement(partner))} rel="noopener noreferrer" target="_blank">WhatsApp</a> : null}
                          <button aria-label={t(`Edit ${partner.name}`, `Ubah ${partner.name}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(partner)} type="button">{t("Edit", "Ubah")}</button>
                          <button aria-label={t(`Delete ${partner.name}`, `Hapus ${partner.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(partner.id)} type="button">{t("Delete", "Hapus")}</button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <h3 className="mt-8 text-lg font-semibold">{t("Commission paid", "Komisi dibayarkan")}</h3>
          <div className="inset-panel mt-3">
            {payouts.length === 0 ? <p className="p-6 text-sm text-muted">{t("Nothing paid yet.", "Belum ada pembayaran.")}</p> : payouts.map((payout) => (
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/10 px-5 py-3 text-sm last:border-0" key={payout.id}>
                <div className="min-w-0">
                  <p className="font-semibold text-ink">{nameOf(payout.partnerId)}</p>
                  <p className="text-xs text-muted">{shownDate(payout.paidOn)} · {paymentLabel(payout.method)}{payout.note ? ` · ${payout.note}` : ""}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{formatMoney(payout.amount)}</span>
                  {confirmingUndo === payout.id ? (
                    <>
                      <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleUndo(payout)} type="button">{t("Confirm", "Konfirmasi")}</button>
                      <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingUndo(null)} type="button">{t("Cancel", "Batal")}</button>
                    </>
                  ) : (
                    <button aria-label={t(`Take back the payment of ${formatMoney(payout.amount)}`, `Batalkan pembayaran ${formatMoney(payout.amount)}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingUndo(payout.id)} type="button">{t("Undo", "Batalkan")}</button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">{t("Each payment is also on the Expenses page as Partner commissions. Undoing it removes that expense too.", "Setiap pembayaran juga tercatat di halaman Biaya sebagai Komisi rekanan. Membatalkannya juga menghapus biaya itu.")}</p>
        </section>

        <div className="space-y-6">
          {paying ? (
            <form className="surface h-fit p-5 sm:p-6" onSubmit={(event) => void handlePay(event)}>
              <h2 className="text-xl font-semibold text-ink">{t(`Pay ${payingPartner?.name ?? "partner"}`, `Bayar ${payingPartner?.name ?? "rekanan"}`)}</h2>
              <p className="mt-2 text-sm text-muted">{t(`Owed ${formatMoney(payingOwed)} in commission.`, `Komisi terutang ${formatMoney(payingOwed)}.`)}</p>
              <div className="mt-5 space-y-4">
                <label className="block text-sm font-semibold text-ink">
                  {t("Amount", "Jumlah")} ({currency})
                  <input required className="input-field" min="0" step="any" type="number" value={paying.amount} onChange={(event) => setPaying({ ...paying, amount: event.target.value })} />
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-sm font-semibold text-ink">
                    {t("Paid by", "Dibayar dengan")}
                    <select className="input-field" value={paying.method} onChange={(event) => setPaying({ ...paying, method: event.target.value as PaymentMethod })}>
                      {PAYMENT_METHODS.map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}
                    </select>
                  </label>
                  <label className="block text-sm font-semibold text-ink">
                    {t("Day", "Tanggal")}
                    <input required className="input-field" type="date" value={paying.paidOn} onChange={(event) => setPaying({ ...paying, paidOn: event.target.value })} />
                  </label>
                </div>
                <label className="block text-sm font-semibold text-ink">
                  {t("Note (optional)", "Catatan (opsional)")}
                  <input className="input-field" placeholder={t("e.g. November commission", "mis. Komisi November")} value={paying.note} onChange={(event) => setPaying({ ...paying, note: event.target.value })} />
                </label>
              </div>
              <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{t("Record payment", "Catat pembayaran")}</button>
              <button className="secondary-btn mt-2 w-full" onClick={() => setPaying(null)} type="button">{t("Cancel", "Batal")}</button>
            </form>
          ) : null}

          <form className="surface h-fit p-5 sm:p-6" onSubmit={(event) => void handleSubmit(event)}>
            <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit partner", "Ubah rekanan") : t("New partner", "Rekanan baru")}</h2>
            <div className="mt-5 space-y-4">
              <label className="block text-sm font-semibold text-ink">
                {t("Name", "Nama")}
                <input required className="input-field" placeholder={t("e.g. Salon Ayu", "mis. Salon Ayu")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Phone / WhatsApp (optional)", "Telepon / WhatsApp (opsional)")}
                <input className="input-field" inputMode="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} />
              </label>
              <div className="segmented flex text-sm" role="group" aria-label={t("Commission type", "Jenis komisi")}>
                <button aria-pressed={form.commissionKind === "percent"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, commissionKind: "percent" })} type="button">{t("Percentage", "Persentase")}</button>
                <button aria-pressed={form.commissionKind === "fixed"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, commissionKind: "fixed" })} type="button">{t("Per sale", "Per penjualan")}</button>
              </div>
              <label className="block text-sm font-semibold text-ink">
                {form.commissionKind === "percent" ? `${t("Commission", "Komisi")} (%)` : `${t("Commission per sale", "Komisi per penjualan")} (${currency})`}
                <input required className="input-field" max={form.commissionKind === "percent" ? "100" : undefined} min="0" step="any" type="number" value={form.commissionValue} onChange={(event) => setForm({ ...form, commissionValue: event.target.value })} />
              </label>
              {formValue > 0 ? <p className="text-xs leading-5 text-muted">{form.commissionKind === "percent" ? t(`On a sale of ${formatMoney(500000)} before tax they earn ${formatMoney(Math.round((500000 * formValue) / 100))}.`, `Dari penjualan ${formatMoney(500000)} sebelum pajak, rekanan mendapat ${formatMoney(Math.round((500000 * formValue) / 100))}.`) : t(`They earn ${formatMoney(formValue)} on each sale they bring, but never more than the sale itself.`, `Rekanan mendapat ${formatMoney(formValue)} dari setiap penjualan yang dibawa, tidak lebih dari nilai penjualan itu.`)}</p> : null}
              <label className="block text-sm font-semibold text-ink">
                {t("Note (optional)", "Catatan (opsional)")}
                <input className="input-field" value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
              </label>
              <label className="flex items-center gap-3 text-sm font-semibold text-ink">
                <input checked={form.active} type="checkbox" onChange={(event) => setForm({ ...form, active: event.target.checked })} />
                {t("Can be chosen at the POS", "Bisa dipilih di kasir")}
              </label>
            </div>
            <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add partner", "Tambah rekanan")}</button>
            {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
            <p className="mt-3 text-xs leading-5 text-muted">{t("Commission is worked out when the sale is recorded, so changing it later does not change past sales. A partner with sales cannot be deleted: switch them off instead.", "Komisi dihitung saat penjualan dicatat, jadi mengubahnya nanti tidak mengubah penjualan lama. Rekanan yang punya penjualan tidak bisa dihapus: nonaktifkan saja.")}</p>
          </form>
        </div>
      </div>
    </main>
  );
}
