"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { getCatalogCategories, refreshCatalog, type CatalogCategory } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { text, useLocale, type Text } from "@/lib/locale";
import { createPromo, DEFAULT_STAMPS, deletePromo, getPromos, getStampSettings, promoPrice, promoStatus, saveStampSettings, updatePromo, type ProductPromo, type PromoKind, type PromoStatus, type StampSettings } from "@/lib/promos/repository";
import { getStoreSettings, shopClock, type ShopClock } from "@/lib/settings/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
type Scope = "product" | "category";
/** Days of the week as the form lists them, Monday first. 0 is Sunday. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const emptyForm = { scope: "product" as Scope, productId: "", categoryId: "", name: "", kind: "percent" as PromoKind, value: "", buyQty: "2", getQty: "1", startsOn: "", endsOn: "", startsAt: "", endsAt: "", weekdays: ALL_DAYS, active: true };
const statusRank: Record<PromoStatus, number> = { live: 0, waiting: 1, scheduled: 2, off: 3, ended: 4 };

/** What has been typed in the stamp card form. Anything not typed shows the saved setting. */
type StampDraft = { enabled?: boolean; stampsNeeded?: string; earnPer?: StampSettings["earnPer"]; minSpend?: string; reward?: string };

export default function PromosPage() {
  const { currency, formatMoney, formatDate, convertInput, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [promos, setPromos] = useState<ProductPromo[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [stamps, setStamps] = useState<StampSettings>(DEFAULT_STAMPS);
  const [stampDraft, setStampDraft] = useState<StampDraft | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading promos...", "Memuat promo..."));
  // Now by the shop's clock, for which promos are running.
  const [now, setNow] = useState<ShopClock>(() => shopClock());

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, catalog, categoryRows, stampRow, storeSettings] = await Promise.all([getCurrentUserRole(), getPromos(), refreshCatalog(), getCatalogCategories(), getStampSettings(), getStoreSettings()]);
      const clock = shopClock(storeSettings.timeZone);
      setRole(currentRole);
      setPromos(rows);
      setProducts(catalog);
      setCategories(categoryRows);
      setStamps(stampRow);
      setNow(clock);
      const running = rows.filter((promo) => promoStatus(promo, clock) === "live").length;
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
  const productOf = (id: string | null) => (id ? products.find((product) => product.id === id) : undefined);
  const categoryOf = (id: string | null) => (id ? categories.find((category) => category.id === id) : undefined);
  const productsIn = (categoryId: string) => products.filter((product) => product.categoryId === categoryId);
  const productCount = (count: number) => t(count === 1 ? "1 product" : `${count} products`, `${count} produk`);
  /** "Buy 2 get 1" in the chosen language. */
  const offerWords = (buy: number, get: number) => t(`Buy ${buy} get ${get}`, `Beli ${buy} gratis ${get}`);
  /** What the promo is on: the product's or category's name. */
  const targetName = (promo: Pick<ProductPromo, "productId" | "categoryId">) => {
    if (promo.productId) return productOf(promo.productId)?.name ?? t("Deleted product", "Produk terhapus");
    return categoryOf(promo.categoryId)?.name ?? t("Deleted category", "Kategori terhapus");
  };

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
    setForm({
      scope: promo.productId ? "product" : "category",
      productId: promo.productId ?? "",
      categoryId: promo.categoryId ?? "",
      name: promo.name,
      kind: promo.kind,
      value: promo.kind === "percent" ? String(promo.value) : promo.kind === "fixed" ? money(promo.value) : "",
      buyQty: String(promo.buyQty || 2),
      getQty: String(promo.getQty || 1),
      startsOn: promo.startsOn ?? "",
      endsOn: promo.endsOn ?? "",
      startsAt: promo.startsAt ?? "",
      endsAt: promo.endsAt ?? "",
      weekdays: promo.weekdays ?? ALL_DAYS,
      active: promo.active,
    });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const buyQty = Number(form.buyQty) || 0;
    const getQty = Number(form.getQty) || 0;
    const target = { productId: form.scope === "product" ? form.productId : null, categoryId: form.scope === "category" ? form.categoryId : null };
    // An offer with no name is saved as "Buy 2 get 1" in the language in use, so receipts and the online store show it.
    const name = form.name.trim() || (form.kind === "buy_get" ? offerWords(buyQty, getQty) : "");
    const value = form.kind === "percent" ? Number(form.value) || 0 : form.kind === "fixed" ? parseInput(form.value) : 0;
    const input = { ...target, name, kind: form.kind, value, buyQty, getQty, startsOn: form.startsOn || null, endsOn: form.endsOn || null, startsAt: form.startsAt || null, endsAt: form.endsAt || null, weekdays: form.weekdays, active: form.active };
    const label = targetName(target);
    const saved = editingId
      ? await run(text("Saving promo...", "Menyimpan promo..."), text(`Promo on ${label} updated`, `Promo ${label} diperbarui`), () => updatePromo(editingId, input))
      : await run(text("Adding promo...", "Menambah promo..."), text(`Promo on ${label} added`, `Promo ${label} ditambahkan`), () => createPromo(input));
    if (saved) cancelEdit();
  }

  async function handleDelete(promo: ProductPromo) {
    setConfirmingDelete(null);
    const label = targetName(promo);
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
    const state = promoStatus(promo, now);
    if (state === "live") return t("Running", "Berjalan");
    if (state === "scheduled") return promo.startsOn ? t(`From ${shownDate(promo.startsOn)}`, `Mulai ${shownDate(promo.startsOn)}`) : t("Soon", "Segera");
    if (state === "waiting") return t("Not now", "Belum jamnya");
    if (state === "ended") return t("Ended", "Selesai");
    return t("Off", "Nonaktif");
  };
  const period = (promo: ProductPromo) => {
    if (promo.startsOn && promo.endsOn) return `${shownDate(promo.startsOn)} – ${shownDate(promo.endsOn)}`;
    if (promo.startsOn) return t(`from ${shownDate(promo.startsOn)}`, `mulai ${shownDate(promo.startsOn)}`);
    if (promo.endsOn) return t(`until ${shownDate(promo.endsOn)}`, `s.d. ${shownDate(promo.endsOn)}`);
    return t("no end date", "tanpa batas waktu");
  };
  const dayName = (day: number) => t(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day], ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"][day]);
  /** When in the week it runs, e.g. "Mon–Fri · 15:00–17:00". Empty for all day, every day. */
  const schedule = (promo: Pick<ProductPromo, "weekdays" | "startsAt" | "endsAt">) => {
    // Days next to each other in the week (Monday first) are joined: three or more as "Mon–Fri".
    const runs: number[][] = [];
    for (const day of WEEK_ORDER) {
      if (!promo.weekdays?.includes(day)) continue;
      const last = runs[runs.length - 1];
      if (last && WEEK_ORDER.indexOf(last[last.length - 1]) === WEEK_ORDER.indexOf(day) - 1) last.push(day);
      else runs.push([day]);
    }
    const days = runs.map((run) => (run.length >= 3 ? `${dayName(run[0])}–${dayName(run[run.length - 1])}` : run.map(dayName).join(", "))).join(", ");
    const hours = promo.startsAt && promo.endsAt ? `${promo.startsAt}–${promo.endsAt}` : "";
    return [days, hours].filter(Boolean).join(" · ");
  };
  const offerText = (promo: ProductPromo) => (promo.kind === "buy_get" ? offerWords(promo.buyQty, promo.getQty) : promo.kind === "percent" ? `${promo.value}%` : formatMoney(promo.value));
  const sorted = [...promos].sort((left, right) => statusRank[promoStatus(left, now)] - statusRank[promoStatus(right, now)] || targetName(left).localeCompare(targetName(right)));

  // What the promo being typed would do, for the line under the amount.
  const formProduct = form.scope === "product" ? productOf(form.productId) : undefined;
  const formCategory = form.scope === "category" ? categoryOf(form.categoryId) : undefined;
  const formBuy = Number(form.buyQty) || 0;
  const formGet = Number(form.getQty) || 0;
  const formValue = form.kind === "percent" ? Number(form.value) || 0 : form.kind === "fixed" && form.value ? parseInput(form.value) : 0;
  let preview: string | null = null;
  if (form.kind === "buy_get" && formBuy > 0 && formGet > 0) {
    if (formProduct) preview = t(`${formBuy + formGet} items for ${formatMoney(formProduct.price * formBuy)} instead of ${formatMoney(formProduct.price * (formBuy + formGet))}.`, `${formBuy + formGet} item seharga ${formatMoney(formProduct.price * formBuy)}, normalnya ${formatMoney(formProduct.price * (formBuy + formGet))}.`);
    else if (formCategory) preview = t(`Mix any ${formBuy + formGet} items from ${formCategory.name}: the cheapest ${formGet} ${formGet === 1 ? "is" : "are"} free.`, `Campur ${formBuy + formGet} item dari ${formCategory.name}: ${formGet} yang termurah gratis.`);
  } else if (formValue > 0) {
    if (formProduct) preview = t(`Sells at ${formatMoney(promoPrice(formProduct.price, { kind: form.kind, value: formValue }))} instead of ${formatMoney(formProduct.price)}.`, `Dijual ${formatMoney(promoPrice(formProduct.price, { kind: form.kind, value: formValue }))}, normalnya ${formatMoney(formProduct.price)}.`);
    else if (formCategory) {
      const count = productsIn(formCategory.id).length;
      const off = form.kind === "percent" ? `${formValue}%` : formatMoney(formValue);
      preview = t(`Takes ${off} off ${count === 1 ? "the one product" : `each of the ${count} products`} in ${formCategory.name}.`, `Memotong ${off} dari setiap produk di ${formCategory.name} (${count} produk).`);
    }
  }

  const needed = Number(stampForm.stampsNeeded) || 0;
  const rewardShown = stampForm.reward ? formatMoney(parseInput(stampForm.reward)) : formatMoney(0);
  const minShown = stampForm.minSpend ? formatMoney(parseInput(stampForm.minSpend)) : formatMoney(0);
  const stampSummary = stampForm.earnPer === "item"
    ? t(`One stamp for each item bought. ${needed} stamps fill a card, worth ${rewardShown} off a later sale.`, `Satu stempel untuk setiap item yang dibeli. ${needed} stempel memenuhi satu kartu, senilai potongan ${rewardShown} di belanja berikutnya.`)
    : t(`One stamp for each sale of ${minShown} or more before tax. ${needed} stamps fill a card, worth ${rewardShown} off a later sale.`, `Satu stempel untuk setiap belanja minimal ${minShown} sebelum pajak. ${needed} stempel memenuhi satu kartu, senilai potongan ${rewardShown} di belanja berikutnya.`);

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Promos & stamps", "Promo & stempel")} subtitle={t("Timed promos, free-item offers and the stamp card", "Promo berjangka, penawaran gratis item, dan kartu stempel")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Promotions", "Promo")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Product promos", "Promo produk")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>
          <p className="mb-5 max-w-2xl text-sm leading-6 text-muted">{t("A promo takes a percentage or an amount off a product, or off every product in a category, for the days you choose. An offer gives items free instead: buy 2, get 1. The POS and the online store use them on their own. When a customer's price list is cheaper, they get that instead: the two do not add up, and only items sold at their normal price count towards an offer.", "Promo memotong persentase atau nominal dari satu produk, atau dari semua produk dalam satu kategori, pada hari yang dipilih. Penawaran memberi item gratis: beli 2, gratis 1. Kasir dan toko online otomatis memakainya. Jika daftar harga pelanggan lebih murah, harga itu yang dipakai: keduanya tidak digabung, dan hanya item berharga normal yang dihitung untuk penawaran.")}</p>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[660px]">
              <div className="grid grid-cols-[minmax(160px,1fr)_110px_120px_110px_130px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("On", "Untuk")}</span>
                <span className="text-right">{t("Offer", "Penawaran")}</span>
                <span className="text-right">{t("Promo price", "Harga promo")}</span>
                <span className="text-right">Status</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              {sorted.length === 0 ? <p className="p-8 text-sm text-muted">{t("No promos yet. Add one with the form.", "Belum ada promo. Tambahkan lewat formulir.")}</p> : sorted.map((promo) => {
                const product = productOf(promo.productId);
                const state = promoStatus(promo, now);
                const target = targetName(promo);
                const count = promo.categoryId ? productsIn(promo.categoryId).length : 0;
                return (
                  <div className={`grid grid-cols-[minmax(160px,1fr)_110px_120px_110px_130px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === promo.id ? "bg-white/70" : ""}`} key={promo.id}>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">
                        {target}
                        {promo.categoryId ? <span className="ml-2 rounded-full bg-brand-soft px-2 py-0.5 align-middle text-[10px] font-bold uppercase tracking-[0.12em] text-brand-strong">{t("Category", "Kategori")}</span> : null}
                      </p>
                      <p className="mt-1 truncate text-xs text-muted">{promo.name && promo.name !== offerText(promo) ? `${promo.name} · ` : ""}{promo.categoryId ? `${productCount(count)} · ` : ""}{period(promo)}{schedule(promo) ? ` · ${schedule(promo)}` : ""}</p>
                    </div>
                    <span className="text-right text-sm font-semibold">{offerText(promo)}</span>
                    <span className="text-right text-sm">
                      {promo.kind === "buy_get" ? <span className="text-xs text-muted">{t(`${promo.getQty} free per ${promo.buyQty + promo.getQty}`, `${promo.getQty} gratis tiap ${promo.buyQty + promo.getQty}`)}</span>
                        : product ? <>{formatMoney(promoPrice(product.price, promo))}<span className="block text-xs text-muted line-through">{formatMoney(product.price)}</span></>
                        : <span className="text-xs text-muted">{promo.categoryId ? t("Each product", "Tiap produk") : "—"}</span>}
                    </span>
                    <span className={`text-right text-xs font-semibold ${state === "live" ? "text-success" : state === "scheduled" || state === "waiting" ? "text-gold" : "text-brand-strong"}`}>{statusLabel(promo)}</span>
                    <div className="flex justify-end gap-1">
                      {confirmingDelete === promo.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(promo)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          <button aria-label={t(`Edit the promo on ${target}`, `Ubah promo ${target}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(promo)} type="button">{t("Edit", "Ubah")}</button>
                          <button aria-label={t(`Delete the promo on ${target}`, `Hapus promo ${target}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(promo.id)} type="button">{t("Delete", "Hapus")}</button>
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
              <div className="segmented flex text-sm" role="group" aria-label={t("Promo applies to", "Promo berlaku untuk")}>
                <button aria-pressed={form.scope === "product"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, scope: "product" })} type="button">{t("One product", "Satu produk")}</button>
                <button aria-pressed={form.scope === "category"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, scope: "category" })} type="button">{t("A category", "Satu kategori")}</button>
              </div>
              {form.scope === "product" ? (
                <label className="block text-sm font-semibold text-ink">
                  {t("Product", "Produk")}
                  <select required className="input-field" value={form.productId} onChange={(event) => setForm({ ...form, productId: event.target.value })}>
                    <option value="">{t("Choose a product", "Pilih produk")}</option>
                    {products.map((product) => <option key={product.id} value={product.id}>{product.name} · {formatMoney(product.price)}</option>)}
                  </select>
                </label>
              ) : (
                <label className="block text-sm font-semibold text-ink">
                  {t("Category", "Kategori")}
                  <select required className="input-field" value={form.categoryId} onChange={(event) => setForm({ ...form, categoryId: event.target.value })}>
                    <option value="">{t("Choose a category", "Pilih kategori")}</option>
                    {categories.map((category) => <option key={category.id} value={category.id}>{category.name} · {productCount(productsIn(category.id).length)}</option>)}
                  </select>
                  {categories.length === 0 ? <span className="mt-1 block text-xs font-normal text-muted">{t("No categories yet. Add them on the Catalog page.", "Belum ada kategori. Tambahkan di halaman Katalog.")}</span> : null}
                </label>
              )}
              <div className="segmented flex text-sm" role="group" aria-label={t("Promo type", "Jenis promo")}>
                <button aria-pressed={form.kind === "percent"} className="flex-1 px-2 py-2" onClick={() => setForm({ ...form, kind: "percent" })} type="button">{t("Percentage", "Persentase")}</button>
                <button aria-pressed={form.kind === "fixed"} className="flex-1 px-2 py-2" onClick={() => setForm({ ...form, kind: "fixed" })} type="button">{t("Amount", "Nominal")}</button>
                <button aria-pressed={form.kind === "buy_get"} className="flex-1 px-2 py-2" onClick={() => setForm({ ...form, kind: "buy_get" })} type="button">{t("Buy X get Y", "Beli X gratis Y")}</button>
              </div>
              {form.kind === "buy_get" ? (
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-sm font-semibold text-ink">
                    {t("Customer buys", "Pelanggan beli")}
                    <input required className="input-field" max="20" min="1" step="1" type="number" value={form.buyQty} onChange={(event) => setForm({ ...form, buyQty: event.target.value })} />
                  </label>
                  <label className="block text-sm font-semibold text-ink">
                    {t("And gets free", "Dan dapat gratis")}
                    <input required className="input-field" max="20" min="1" step="1" type="number" value={form.getQty} onChange={(event) => setForm({ ...form, getQty: event.target.value })} />
                  </label>
                </div>
              ) : (
                <label className="block text-sm font-semibold text-ink">
                  {form.kind === "percent" ? `${t("Off each item", "Potongan per item")} (%)` : `${t("Off each item", "Potongan per item")} (${currency})`}
                  <input required className="input-field" max={form.kind === "percent" ? "100" : undefined} min="0" step="any" type="number" value={form.value} onChange={(event) => setForm({ ...form, value: event.target.value })} />
                </label>
              )}
              {preview ? <p className="rounded-xl bg-success-soft px-3 py-2 text-xs font-semibold text-success">{preview}</p> : null}
              <label className="block text-sm font-semibold text-ink">
                {t("Name (optional)", "Nama (opsional)")}
                <input className="input-field" placeholder={form.kind === "buy_get" ? offerWords(formBuy || 2, formGet || 1) : t("e.g. Payday sale", "mis. Promo gajian")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
              </label>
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
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-semibold text-ink">
                  {t("From (time)", "Dari jam")}
                  <input className="input-field" type="time" value={form.startsAt} onChange={(event) => setForm({ ...form, startsAt: event.target.value })} />
                </label>
                <label className="block text-sm font-semibold text-ink">
                  {t("Until", "Sampai jam")}
                  <input className="input-field" min={form.startsAt || undefined} type="time" value={form.endsAt} onChange={(event) => setForm({ ...form, endsAt: event.target.value })} />
                </label>
              </div>
              <fieldset>
                <legend className="text-sm font-semibold text-ink">{t("Days of the week", "Hari dalam seminggu")}</legend>
                <div className="segmented mt-2 flex text-xs" role="group" aria-label={t("Days of the week", "Hari dalam seminggu")}>
                  {WEEK_ORDER.map((day) => <button aria-pressed={form.weekdays.includes(day)} className="flex-1 px-1 py-2" key={day} onClick={() => setForm({ ...form, weekdays: form.weekdays.includes(day) ? form.weekdays.filter((picked) => picked !== day) : [...form.weekdays, day] })} type="button">{dayName(day)}</button>)}
                </div>
              </fieldset>
              <p className="text-xs leading-5 text-muted">{t("For a happy hour, set the times and days. Leave the times empty to run all day. They follow the shop's clock (Settings), and the end time is not included: 15:00 to 17:00 stops at 17:00.", "Untuk happy hour, isi jam dan harinya. Kosongkan jam jika berlaku sepanjang hari. Jam mengikuti zona waktu toko (Pengaturan), dan jam akhir tidak termasuk: 15:00 sampai 17:00 berhenti tepat pukul 17:00.")}</p>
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
