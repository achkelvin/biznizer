"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { text, useLocale, type Text } from "@/lib/locale";
import { createPromo, DEFAULT_STAMPS, deletePromo, getPromos, getStampSettings, promoPrice, promoStatus, saveStampSettings, updatePromo, type ProductPromo, type PromoKind, type PromoStatus, type StampSettings } from "@/lib/promos/repository";
import { localDateKey } from "@/lib/reports/summary";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyForm = { productId: "", name: "", kind: "percent" as PromoKind, value: "", startsOn: "", endsOn: "", active: true };
const statusRank: Record<PromoStatus, number> = { live: 0, scheduled: 1, off: 2, ended: 3 };

/** What has been typed in the stamp card form. Anything not typed shows the saved setting. */
type StampDraft = { enabled?: boolean; stampsNeeded?: string; earnPer?: StampSettings["earnPer"]; minSpend?: string; reward?: string };

export default function PromosPage() {
  const { currency, formatMoney, formatDate, convertInput, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [promos, setPromos] = useState<ProductPromo[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [stamps, setStamps] = useState<StampSettings>(DEFAULT_STAMPS);
  const [stampDraft, setStampDraft] = useState<StampDraft | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading promos...", "Memuat promo..."));
  const [today, setToday] = useState("");

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, catalog, stampRow] = await Promise.all([getCurrentUserRole(), getPromos(), refreshCatalog(), getStampSettings()]);
      const day = localDateKey(new Date());
      setRole(currentRole);
      setPromos(rows);
      setProducts(catalog);
      setStamps(stampRow);
      setToday(day);
      const running = rows.filter((promo) => promoStatus(promo, day) === "live").length;
      setStatus(message ?? text(`${running} running · ${rows.length} in all`, `${running} berjalan · ${rows.length} total`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load promos.", "Gagal memuat promo."));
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
  const productOf = (id: string) => products.find((product) => product.id === id);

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

  function startEdit(promo: ProductPromo) {
    setConfirmingDelete(null);
    setEditingId(promo.id);
    setForm({ productId: promo.productId, name: promo.name, kind: promo.kind, value: promo.kind === "percent" ? String(promo.value) : money(promo.value), startsOn: promo.startsOn ?? "", endsOn: promo.endsOn ?? "", active: promo.active });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { productId: form.productId, name: form.name, kind: form.kind, value: form.kind === "percent" ? Number(form.value) || 0 : parseInput(form.value), startsOn: form.startsOn || null, endsOn: form.endsOn || null, active: form.active };
    const label = productOf(form.productId)?.name ?? t("Promo", "Promo");
    const saved = editingId
      ? await run(text("Saving promo...", "Menyimpan promo..."), text(`Promo on ${label} updated`, `Promo ${label} diperbarui`), () => updatePromo(editingId, input))
      : await run(text("Adding promo...", "Menambah promo..."), text(`Promo on ${label} added`, `Promo ${label} ditambahkan`), () => createPromo(input));
    if (saved) cancelEdit();
  }

  async function handleDelete(promo: ProductPromo) {
    setConfirmingDelete(null);
    const label = productOf(promo.productId)?.name ?? t("Promo", "Promo");
    if (await run(text("Deleting promo...", "Menghapus promo..."), text(`Promo on ${label} deleted`, `Promo ${label} dihapus`), () => deletePromo(promo.id)) && editingId === promo.id) cancelEdit();
  }

  const stampForm = {
    enabled: stampDraft?.enabled ?? stamps.enabled,
    stampsNeeded: stampDraft?.stampsNeeded ?? String(stamps.stampsNeeded),
    earnPer: stampDraft?.earnPer ?? stamps.earnPer,
    minSpend: stampDraft?.minSpend ?? money(stamps.minSpend),
    reward: stampDraft?.reward ?? money(stamps.reward),
  };

  async function handleStamps(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const settings: StampSettings = { enabled: stampForm.enabled, stampsNeeded: Number(stampForm.stampsNeeded) || 0, earnPer: stampForm.earnPer, minSpend: stampForm.minSpend ? parseInput(stampForm.minSpend) : 0, reward: stampForm.reward ? parseInput(stampForm.reward) : 0 };
    if (await run(text("Saving stamp card...", "Menyimpan kartu stempel..."), text("Stamp card saved", "Kartu stempel tersimpan"), () => saveStampSettings(settings))) setStampDraft(null);
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Promos & stamps", "Promo & stempel")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Promos and the stamp card are set up by managers and owners. They apply at the POS on their own.", "Promo dan kartu stempel diatur oleh manajer dan pemilik. Keduanya otomatis berlaku di kasir.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const shownDate = (key: string) => formatDate(`${key}T00:00:00`, { dateStyle: "medium" });
  const statusLabel = (promo: ProductPromo) => {
    const state = promoStatus(promo, today);
    if (state === "live") return t("Running", "Berjalan");
    if (state === "scheduled") return promo.startsOn ? t(`From ${shownDate(promo.startsOn)}`, `Mulai ${shownDate(promo.startsOn)}`) : t("Soon", "Segera");
    if (state === "ended") return t("Ended", "Selesai");
    return t("Off", "Nonaktif");
  };
  const period = (promo: ProductPromo) => {
    if (promo.startsOn && promo.endsOn) return `${shownDate(promo.startsOn)} – ${shownDate(promo.endsOn)}`;
    if (promo.startsOn) return t(`from ${shownDate(promo.startsOn)}`, `mulai ${shownDate(promo.startsOn)}`);
    if (promo.endsOn) return t(`until ${shownDate(promo.endsOn)}`, `s.d. ${shownDate(promo.endsOn)}`);
    return t("no end date", "tanpa batas waktu");
  };
  const sorted = [...promos].sort((left, right) => statusRank[promoStatus(left, today)] - statusRank[promoStatus(right, today)] || (productOf(left.productId)?.name ?? "").localeCompare(productOf(right.productId)?.name ?? ""));

  // What the promo being typed would sell the product at.
  const formProduct = productOf(form.productId);
  const formValue = form.kind === "percent" ? Number(form.value) || 0 : form.value ? parseInput(form.value) : 0;
  const preview = formProduct && formValue > 0 ? { price: promoPrice(formProduct.price, { kind: form.kind, value: formValue }), normal: formProduct.price } : null;

  const needed = Number(stampForm.stampsNeeded) || 0;
  const rewardShown = stampForm.reward ? formatMoney(parseInput(stampForm.reward)) : formatMoney(0);
  const minShown = stampForm.minSpend ? formatMoney(parseInput(stampForm.minSpend)) : formatMoney(0);
  const stampSummary = stampForm.earnPer === "item"
    ? t(`One stamp for each item bought. ${needed} stamps fill a card, worth ${rewardShown} off a later sale.`, `Satu stempel untuk setiap item yang dibeli. ${needed} stempel memenuhi satu kartu, senilai potongan ${rewardShown} di belanja berikutnya.`)
    : t(`One stamp for each sale of ${minShown} or more before tax. ${needed} stamps fill a card, worth ${rewardShown} off a later sale.`, `Satu stempel untuk setiap belanja minimal ${minShown} sebelum pajak. ${needed} stempel memenuhi satu kartu, senilai potongan ${rewardShown} di belanja berikutnya.`);

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Promos & stamps", "Promo & stempel")} subtitle={t("Timed product promos and the stamp card", "Promo produk berjangka dan kartu stempel")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Promotions", "Promo")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Product promos", "Promo produk")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>
          <p className="mb-5 max-w-2xl text-sm leading-6 text-muted">{t("A promo takes a percentage or an amount off one product for the days you choose. The POS uses the promo price on its own. When a customer's price list is cheaper, they get that instead: the two do not add up.", "Promo memotong persentase atau nominal dari satu produk pada hari yang dipilih. Kasir otomatis memakai harga promo. Jika daftar harga pelanggan lebih murah, harga itu yang dipakai: keduanya tidak digabung.")}</p>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[640px]">
              <div className="grid grid-cols-[minmax(160px,1fr)_90px_120px_110px_130px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Product", "Produk")}</span>
                <span className="text-right">{t("Off", "Potongan")}</span>
                <span className="text-right">{t("Promo price", "Harga promo")}</span>
                <span className="text-right">Status</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              {sorted.length === 0 ? <p className="p-8 text-sm text-muted">{t("No promos yet. Add one with the form.", "Belum ada promo. Tambahkan lewat formulir.")}</p> : sorted.map((promo) => {
                const product = productOf(promo.productId);
                const state = promoStatus(promo, today);
                return (
                  <div className={`grid grid-cols-[minmax(160px,1fr)_90px_120px_110px_130px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === promo.id ? "bg-white/70" : ""}`} key={promo.id}>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">{product?.name ?? t("Deleted product", "Produk terhapus")}</p>
                      <p className="mt-1 truncate text-xs text-muted">{promo.name ? `${promo.name} · ` : ""}{period(promo)}</p>
                    </div>
                    <span className="text-right text-sm font-semibold">{promo.kind === "percent" ? `${promo.value}%` : formatMoney(promo.value)}</span>
                    <span className="text-right text-sm">{product ? <>{formatMoney(promoPrice(product.price, promo))}<span className="block text-xs text-muted line-through">{formatMoney(product.price)}</span></> : "—"}</span>
                    <span className={`text-right text-xs font-semibold ${state === "live" ? "text-success" : state === "scheduled" ? "text-gold" : "text-brand-strong"}`}>{statusLabel(promo)}</span>
                    <div className="flex justify-end gap-1">
                      {confirmingDelete === promo.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(promo)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          <button aria-label={t(`Edit the promo on ${product?.name ?? "this product"}`, `Ubah promo ${product?.name ?? "produk ini"}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(promo)} type="button">{t("Edit", "Ubah")}</button>
                          <button aria-label={t(`Delete the promo on ${product?.name ?? "this product"}`, `Hapus promo ${product?.name ?? "produk ini"}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(promo.id)} type="button">{t("Delete", "Hapus")}</button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <div className="space-y-6">
          <form className="surface h-fit p-5 sm:p-6" onSubmit={(event) => void handleSubmit(event)}>
            <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit promo", "Ubah promo") : t("New promo", "Promo baru")}</h2>
            <div className="mt-5 space-y-4">
              <label className="block text-sm font-semibold text-ink">
                {t("Product", "Produk")}
                <select required className="input-field" value={form.productId} onChange={(event) => setForm({ ...form, productId: event.target.value })}>
                  <option value="">{t("Choose a product", "Pilih produk")}</option>
                  {products.map((product) => <option key={product.id} value={product.id}>{product.name} · {formatMoney(product.price)}</option>)}
                </select>
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Name (optional)", "Nama (opsional)")}
                <input className="input-field" placeholder={t("e.g. Payday sale", "mis. Promo gajian")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
              </label>
              <div className="segmented flex text-sm" role="group" aria-label={t("Discount type", "Jenis diskon")}>
                <button aria-pressed={form.kind === "percent"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, kind: "percent" })} type="button">{t("Percentage", "Persentase")}</button>
                <button aria-pressed={form.kind === "fixed"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, kind: "fixed" })} type="button">{t("Fixed amount", "Nominal")}</button>
              </div>
              <label className="block text-sm font-semibold text-ink">
                {form.kind === "percent" ? `${t("Off each item", "Potongan per item")} (%)` : `${t("Off each item", "Potongan per item")} (${currency})`}
                <input required className="input-field" max={form.kind === "percent" ? "100" : undefined} min="0" step="any" type="number" value={form.value} onChange={(event) => setForm({ ...form, value: event.target.value })} />
              </label>
              {preview ? <p className="rounded-xl bg-success-soft px-3 py-2 text-xs font-semibold text-success">{t(`Sells at ${formatMoney(preview.price)} instead of ${formatMoney(preview.normal)}.`, `Dijual ${formatMoney(preview.price)}, normalnya ${formatMoney(preview.normal)}.`)}</p> : null}
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-semibold text-ink">
                  {t("First day", "Mulai")}
                  <input className="input-field" type="date" value={form.startsOn} onChange={(event) => setForm({ ...form, startsOn: event.target.value })} />
                </label>
                <label className="block text-sm font-semibold text-ink">
                  {t("Last day", "Berakhir")}
                  <input className="input-field" min={form.startsOn || undefined} type="date" value={form.endsOn} onChange={(event) => setForm({ ...form, endsOn: event.target.value })} />
                </label>
              </div>
              <p className="text-xs text-muted">{t("Leave a day empty for no limit.", "Kosongkan tanggal jika tanpa batas.")}</p>
              <label className="flex items-center gap-3 text-sm font-semibold text-ink">
                <input checked={form.active} type="checkbox" onChange={(event) => setForm({ ...form, active: event.target.checked })} />
                {t("Switched on", "Aktif")}
              </label>
            </div>
            <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add promo", "Tambah promo")}</button>
            {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
          </form>

          <form className="surface h-fit p-5 sm:p-6" onSubmit={(event) => void handleStamps(event)}>
            <h2 className="text-xl font-semibold text-ink">{t("Stamp card", "Kartu stempel")}</h2>
            <p className="mt-2 text-sm leading-6 text-muted">{t("Customers collect stamps on their sales. At the POS, the cashier can use a full card as a discount.", "Pelanggan mengumpulkan stempel dari belanjanya. Di kasir, kasir bisa memakai kartu penuh sebagai diskon.")}</p>
            <label className="mt-5 flex items-center gap-3 text-sm font-semibold text-ink">
              <input checked={stampForm.enabled} type="checkbox" onChange={(event) => setStampDraft({ ...stampDraft, enabled: event.target.checked })} />
              {t("Stamp card switched on", "Kartu stempel aktif")}
            </label>
            <div className="mt-4 space-y-4">
              <div className="segmented flex text-sm" role="group" aria-label={t("A stamp for", "Stempel untuk")}>
                <button aria-pressed={stampForm.earnPer === "item"} className="flex-1 px-3 py-2" onClick={() => setStampDraft({ ...stampDraft, earnPer: "item" })} type="button">{t("Each item", "Setiap item")}</button>
                <button aria-pressed={stampForm.earnPer === "sale"} className="flex-1 px-3 py-2" onClick={() => setStampDraft({ ...stampDraft, earnPer: "sale" })} type="button">{t("Each sale", "Setiap belanja")}</button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-semibold text-ink">
                  {t("Stamps per card", "Stempel per kartu")}
                  <input required className="input-field" max="100" min="1" step="1" type="number" value={stampForm.stampsNeeded} onChange={(event) => setStampDraft({ ...stampDraft, stampsNeeded: event.target.value })} />
                </label>
                <label className="block text-sm font-semibold text-ink">
                  {t("Full card worth", "Nilai kartu penuh")} ({currency})
                  <input className="input-field" min="0" placeholder="0" step="any" type="number" value={stampForm.reward} onChange={(event) => setStampDraft({ ...stampDraft, reward: event.target.value })} />
                </label>
              </div>
              {stampForm.earnPer === "sale" ? (
                <label className="block text-sm font-semibold text-ink">
                  {t("Least a sale must come to", "Minimal belanja")} ({currency})
                  <input className="input-field" min="0" placeholder="0" step="any" type="number" value={stampForm.minSpend} onChange={(event) => setStampDraft({ ...stampDraft, minSpend: event.target.value })} />
                </label>
              ) : null}
            </div>
            {needed > 0 ? <p className="mt-3 text-xs leading-5 text-muted">{stampSummary}</p> : null}
            <button className="secondary-btn mt-5 w-full py-3" disabled={isSaving} type="submit">{t("Save stamp card", "Simpan kartu stempel")}</button>
          </form>
        </div>
      </div>
    </main>
  );
}
