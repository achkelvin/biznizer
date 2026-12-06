"use client";

import { FormEvent, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { DEFAULT_SETTINGS, getStoreSettings, ROUNDING_STEPS, saveStoreSettings, TIME_ZONES, type RoundingStep, type TimeZone } from "@/lib/settings/repository";

/** How each Indonesian time zone is shown. */
const ZONE_LABELS: Record<TimeZone, string> = { "Asia/Jakarta": "WIB · Jakarta (UTC+7)", "Asia/Makassar": "WITA · Makassar, Bali (UTC+8)", "Asia/Jayapura": "WIT · Jayapura (UTC+9)" };
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

export default function SettingsPage() {
  const { formatMoney, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [form, setForm] = useState({ taxPct: "", roundingStep: 0 as RoundingStep, receiptFooter: "", invoiceHeader: "", invoiceNotes: "", invoiceDueDays: String(DEFAULT_SETTINGS.invoiceDueDays), timeZone: DEFAULT_SETTINGS.timeZone });
  const [status, setStatus] = useState<Text>(text("Loading settings...", "Memuat pengaturan..."));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    const task = window.setTimeout(() => {
      Promise.all([getCurrentUserRole(), getStoreSettings()])
        .then(([currentRole, settings]) => {
          setRole(currentRole);
          setForm({ taxPct: settings.taxPct ? String(settings.taxPct) : "", roundingStep: settings.roundingStep, receiptFooter: settings.receiptFooter, invoiceHeader: settings.invoiceHeader, invoiceNotes: settings.invoiceNotes, invoiceDueDays: String(settings.invoiceDueDays), timeZone: settings.timeZone });
          setStatus(text("Settings loaded", "Pengaturan dimuat"));
        })
        .catch((error: unknown) => setStatus(error instanceof Error ? text(error.message) : text("Could not load settings.", "Gagal memuat pengaturan.")))
        .finally(() => setRoleLoaded(true));
    }, 0);
    return () => window.clearTimeout(task);
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    setStatus(text("Saving settings...", "Menyimpan pengaturan..."));
    try {
      await saveStoreSettings({ taxPct: Number(form.taxPct) || 0, roundingStep: form.roundingStep, receiptFooter: form.receiptFooter, invoiceHeader: form.invoiceHeader, invoiceNotes: form.invoiceNotes, invoiceDueDays: form.invoiceDueDays === "" ? 0 : Number(form.invoiceDueDays), timeZone: form.timeZone });
      setStatus(text("Settings saved", "Pengaturan tersimpan"));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not save settings.", "Gagal menyimpan pengaturan."));
    } finally {
      setIsSaving(false);
    }
  }

  if (role !== "owner" && role !== "manager") {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Settings", "Pengaturan")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Settings are restricted to managers and owners.", "Pengaturan hanya untuk manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  // A worked example so the effect of each setting is clear before saving.
  const exampleTotal = 249000;
  const taxPct = Number(form.taxPct) || 0;
  const withTax = exampleTotal + Math.round((exampleTotal * taxPct) / 100);
  const rounded = form.roundingStep > 0 ? Math.round(withTax / form.roundingStep) * form.roundingStep : withTax;

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Settings", "Pengaturan")} subtitle={t("Tax, rounding, receipts and invoices", "Pajak, pembulatan, struk, dan invoice")} />
      <div className="mx-auto max-w-2xl p-6 sm:p-10">
        <form className="surface p-5 sm:p-6" onSubmit={(event) => void handleSubmit(event)}>
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <h2 className="text-2xl font-semibold tracking-tight">{t("Checkout", "Pembayaran")}</h2>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          <div className="space-y-5">
            <label className="block text-sm font-semibold text-ink">
              {t("Tax (PPN) added to each sale", "Pajak (PPN) ditambahkan ke tiap penjualan")} (%)
              <input className="input-field" max="100" min="0" placeholder="0" step="0.01" type="number" value={form.taxPct} onChange={(event) => setForm({ ...form, taxPct: event.target.value })} />
              <span className="mt-1 block text-xs font-normal leading-5 text-muted">{t("Worked out after discounts. Leave at 0 if your prices already include tax or you do not charge it. Tax is shown apart from revenue in reports.", "Dihitung setelah diskon. Biarkan 0 jika harga sudah termasuk pajak atau tidak dikenakan. Pajak dipisahkan dari pendapatan di laporan.")}</span>
            </label>

            <fieldset>
              <legend className="text-sm font-semibold text-ink">{t("Round each total to the nearest", "Bulatkan total ke kelipatan")}</legend>
              <div className="segmented mt-2 flex text-sm" role="group">
                {ROUNDING_STEPS.map((step) => <button aria-pressed={form.roundingStep === step} className="flex-1 px-3 py-2" key={step} onClick={() => setForm({ ...form, roundingStep: step })} type="button">{step === 0 ? t("No rounding", "Tidak dibulatkan") : `Rp ${step.toLocaleString("id-ID")}`}</button>)}
              </div>
            </fieldset>

            <p className="inset-panel p-3 text-xs leading-5 text-muted">{t("Example", "Contoh")}: {formatMoney(exampleTotal)}{taxPct > 0 ? ` + ${t("tax", "pajak")} ${formatMoney(withTax - exampleTotal)}` : ""}{rounded !== withTax ? ` → ${t("rounded", "dibulatkan")}` : ""} = <strong className="text-ink">{formatMoney(rounded)}</strong></p>

            <label className="block text-sm font-semibold text-ink">
              {t("Receipt footer", "Catatan kaki struk")}
              <textarea className="input-field min-h-20 resize-none" placeholder={t("e.g. Thank you! Follow us @vinoux.id", "mis. Terima kasih! Ikuti kami @vinoux.id")} value={form.receiptFooter} onChange={(event) => setForm({ ...form, receiptFooter: event.target.value })} />
            </label>

            <label className="block text-sm font-semibold text-ink">
              {t("Shop's time zone", "Zona waktu toko")}
              <select className="input-field" value={form.timeZone} onChange={(event) => setForm({ ...form, timeZone: event.target.value as TimeZone })}>
                {TIME_ZONES.map((zone) => <option key={zone} value={zone}>{ZONE_LABELS[zone]}</option>)}
              </select>
              <span className="mt-1 block text-xs font-normal leading-5 text-muted">{t("Promo days and hours (happy hours) follow this clock, at the till and in the online store.", "Hari dan jam promo (happy hour) mengikuti jam ini, di kasir dan di toko online.")}</span>
            </label>
          </div>

          <h2 className="mt-8 border-t border-ink/10 pt-6 text-2xl font-semibold tracking-tight">{t("Invoices and quotes", "Invoice dan penawaran")}</h2>
          <div className="mt-5 space-y-5">
            <label className="block text-sm font-semibold text-ink">
              {t("Your business details", "Data usaha Anda")}
              <textarea className="input-field min-h-24 resize-none" placeholder={"Vinoux Fragrances\nJl. Melati 12, Jakarta\nWA 0812 3456 7890"} value={form.invoiceHeader} onChange={(event) => setForm({ ...form, invoiceHeader: event.target.value })} />
              <span className="mt-1 block text-xs font-normal leading-5 text-muted">{t("Printed at the top of every invoice and quote.", "Dicetak di bagian atas setiap invoice dan penawaran.")}</span>
            </label>
            <label className="block text-sm font-semibold text-ink">
              {t("Days to pay", "Lama jatuh tempo")} ({t("days", "hari")})
              <input className="input-field" max="365" min="0" step="1" type="number" value={form.invoiceDueDays} onChange={(event) => setForm({ ...form, invoiceDueDays: event.target.value })} />
              <span className="mt-1 block text-xs font-normal leading-5 text-muted">{t("A new invoice is due this many days after its date. Quotes use it for how long the prices hold.", "Invoice baru jatuh tempo sekian hari setelah tanggalnya. Penawaran memakainya sebagai masa berlaku harga.")}</span>
            </label>
            <label className="block text-sm font-semibold text-ink">
              {t("Payment details and terms", "Info pembayaran dan ketentuan")}
              <textarea className="input-field min-h-24 resize-none" placeholder={t("e.g. Pay by transfer to BCA 123 456 7890 (Vinoux Fragrances)", "mis. Transfer ke BCA 123 456 7890 a.n. Vinoux Fragrances")} value={form.invoiceNotes} onChange={(event) => setForm({ ...form, invoiceNotes: event.target.value })} />
              <span className="mt-1 block text-xs font-normal leading-5 text-muted">{t("Filled in on every new invoice and quote. It can be changed on each one.", "Otomatis terisi di setiap invoice dan penawaran baru. Bisa diubah per dokumen.")}</span>
            </label>
          </div>

          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{t("Save settings", "Simpan pengaturan")}</button>
        </form>
      </div>
    </main>
  );
}
