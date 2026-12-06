"use client";

// Managers set up the online store here: its address (/shop/<address>), how customers get their
// order, and which products are on it. Orders that come in are on /orders.

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { text, useLocale, type Text } from "@/lib/locale";
import { DEFAULT_ONLINE, getOnlineListings, getOnlineSettings, isValidSlug, saveOnlineListing, saveOnlineSettings, slugify, type OnlineStoreSettings } from "@/lib/online-store/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

type Draft = { sellOnline: boolean; description: string };
const NOT_LISTED: Draft = { sellOnline: true, description: "" };

export default function OnlineStorePage() {
  const { currency, formatMoney, convertInput, parseInput, t, tx } = useLocale();
  // The delivery amounts are kept in rupiah; these hold what is being typed (in the chosen currency) until the box is left.
  const [feeDrafts, setFeeDrafts] = useState<{ fee?: string; freeFrom?: string }>({});
  const money = (value: number) => (value ? String(Number(convertInput(value).toFixed(currency === "IDR" ? 0 : 2))) : "");
  const toRupiah = (value: string) => (value.trim() === "" ? 0 : Math.max(Math.round(parseInput(value)), 0));
  const [role, setRole] = useState<StoreRole | null>(null);
  const [saved, setSaved] = useState<OnlineStoreSettings | null>(null);
  const [form, setForm] = useState<OnlineStoreSettings>(DEFAULT_ONLINE);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [listings, setListings] = useState<Record<string, Draft>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [query, setQuery] = useState("");
  const [origin, setOrigin] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading...", "Memuat..."));
  const [productStatus, setProductStatus] = useState<Text | null>(null);

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, settings, catalog, listingRows] = await Promise.all([getCurrentUserRole(), getOnlineSettings(), refreshCatalog(), getOnlineListings()]);
      setRole(currentRole);
      setSaved(settings);
      setForm(settings ?? DEFAULT_ONLINE);
      setFeeDrafts({});
      setProducts([...catalog].sort((left, right) => (left.category || "￿").localeCompare(right.category || "￿") || left.name.localeCompare(right.name)));
      setListings(Object.fromEntries(listingRows.map((row) => [row.productId, { sellOnline: row.sellOnline, description: row.description }])));
      setDrafts({});
      setStatus(message ?? (settings ? (settings.enabled ? text("Open for orders", "Menerima pesanan") : text("Switched off", "Nonaktif")) : text("Not set up yet", "Belum diatur")));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load the online store.", "Gagal memuat toko online."));
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setOrigin(window.location.origin);
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const isManager = role === "owner" || role === "manager";
  const shopUrl = saved ? `${origin}/shop/${saved.slug}` : "";
  const slugProblem = Boolean(form.slug) && !isValidSlug(form.slug);
  const listingOf = (productId: string): Draft => drafts[productId] ?? listings[productId] ?? NOT_LISTED;
  const isChanged = (productId: string) => {
    const draft = drafts[productId];
    const before = listings[productId] ?? NOT_LISTED;
    return Boolean(draft) && (draft.sellOnline !== before.sellOnline || draft.description.trim() !== before.description);
  };
  const onlineCount = products.filter((product) => listingOf(product.id).sellOnline).length;
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? products.filter((product) => `${product.name} ${product.category} ${product.sku}`.toLowerCase().includes(needle)) : products;
  }, [products, query]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    setStatus(text("Saving...", "Menyimpan..."));
    try {
      await saveOnlineSettings(form);
      await load(form.enabled ? text("Saved: open for orders", "Tersimpan: menerima pesanan") : text("Saved: switched off", "Tersimpan: nonaktif"));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not save.", "Gagal menyimpan."));
    } finally {
      setIsSaving(false);
    }
  }

  async function saveProduct(product: CatalogProduct) {
    const draft = listingOf(product.id);
    setIsSaving(true);
    setProductStatus(text("Saving...", "Menyimpan..."));
    try {
      await saveOnlineListing({ productId: product.id, sellOnline: draft.sellOnline, description: draft.description });
      setListings((current) => ({ ...current, [product.id]: { sellOnline: draft.sellOnline, description: draft.description.trim() } }));
      setDrafts((current) => {
        const rest = { ...current };
        delete rest[product.id];
        return rest;
      });
      setProductStatus(draft.sellOnline ? text(`${product.name} is on the online store`, `${product.name} tampil di toko online`) : text(`${product.name} is hidden from the online store`, `${product.name} disembunyikan dari toko online`));
    } catch (error) {
      setProductStatus(error instanceof Error ? text(error.message) : text("Could not save.", "Gagal menyimpan."));
    } finally {
      setIsSaving(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shopUrl);
      setStatus(text("Link copied", "Tautan disalin"));
    } catch {
      setStatus(text("Could not copy. Select the link and copy it yourself.", "Gagal menyalin. Pilih tautannya lalu salin sendiri."));
    }
  }

  if (role && !isManager) {
    return (
      <main className="min-h-full min-w-0 flex-1 text-ink">
        <AppNav title={t("Online store", "Toko online")} />
        <p className="mx-auto max-w-2xl p-6 text-sm text-muted sm:p-10">{t("Only owners and managers can change the online store. Orders that come in are on ", "Hanya pemilik dan manajer yang bisa mengubah toko online. Pesanan yang masuk ada di ")}<Link className="font-semibold text-ink underline" href="/orders">{t("Online orders", "Pesanan online")}</Link>.</p>
      </main>
    );
  }

  const shareText = t(`Order from ${saved?.displayName || "our shop"} here: ${shopUrl}`, `Pesan di ${saved?.displayName || "toko kami"} lewat sini: ${shopUrl}`);

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Online store", "Toko online")} subtitle={t("A shop page customers order from", "Halaman toko tempat pelanggan memesan")} right={<Link className="secondary-btn px-3 py-2 text-xs" href="/orders">{t("Online orders", "Pesanan online")}</Link>} />

      <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-10">
        {saved ? (
          <section className="surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">{t("Your shop's link", "Tautan toko Anda")}</h2>
              <span className={`pill text-xs ${saved.enabled ? "bg-success-soft text-success" : "bg-white/70 text-muted"}`}>{saved.enabled ? t("Open for orders", "Menerima pesanan") : t("Switched off", "Nonaktif")}</span>
            </div>
            <p className="mt-3 break-all rounded-xl bg-white/60 px-3 py-2 font-mono text-sm">{shopUrl}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a className="primary-btn px-4 py-2 text-sm" href={`/shop/${saved.slug}`} rel="noopener noreferrer" target="_blank">{t("Open the shop", "Buka toko")}</a>
              <button className="secondary-btn px-4 py-2 text-sm" onClick={() => void copyLink()} type="button">{t("Copy link", "Salin tautan")}</button>
              <a className="secondary-btn px-4 py-2 text-sm" href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} rel="noopener noreferrer" target="_blank">{t("Share on WhatsApp", "Bagikan lewat WhatsApp")}</a>
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">{saved.enabled ? t("Put this link in your Instagram bio, WhatsApp status or Google Maps listing. Prices, promos and stock on the page follow your catalog.", "Pasang tautan ini di bio Instagram, status WhatsApp, atau Google Maps. Harga, promo, dan stok di halaman mengikuti katalog Anda.") : t("Until you switch it on below, the page says the shop is not taking orders.", "Sampai Anda mengaktifkannya di bawah, halaman menampilkan bahwa toko tidak menerima pesanan.")}</p>
          </section>
        ) : null}

        <form className="surface p-5 sm:p-6" onSubmit={(event) => void handleSave(event)}>
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <h2 className="text-2xl font-semibold tracking-tight">{saved ? t("Store settings", "Pengaturan toko") : t("Set up your online store", "Atur toko online Anda")}</h2>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          <div className="space-y-5">
            <label className="flex items-center gap-3 text-sm font-semibold text-ink">
              <input checked={form.enabled} type="checkbox" onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />
              {t("Open for orders", "Menerima pesanan")}
            </label>

            <label className="block text-sm font-semibold text-ink">
              {t("Shop name on the page", "Nama toko di halaman")}
              {/* Until the store is saved, the address follows the name unless it was typed by hand. */}
              <input className="input-field" maxLength={80} placeholder="Vinoux Fragrances" value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value, slug: !saved && form.slug === slugify(form.displayName) ? slugify(event.target.value) : form.slug })} />
            </label>

            <div>
              <label className="block text-sm font-semibold text-ink" htmlFor="online-slug">{t("Address", "Alamat")}</label>
              <div className="mt-2 flex min-w-0 items-center overflow-hidden rounded-xl border border-ink/10 bg-white/70 focus-within:border-brand">
                <span className="max-w-[55%] shrink-0 truncate pl-3 text-sm text-muted">{origin ? `${origin.replace(/^https?:\/\//, "")}/shop/` : "/shop/"}</span>
                <input aria-describedby="online-slug-help" aria-invalid={slugProblem || undefined} className="min-w-0 flex-1 bg-transparent py-2.5 pr-3 text-sm outline-none" id="online-slug" maxLength={40} placeholder="vinoux" required value={form.slug} onChange={(event) => setForm({ ...form, slug: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })} />
              </div>
              <p className={`mt-1 text-xs leading-5 ${slugProblem ? "text-brand-strong" : "text-muted"}`} id="online-slug-help">
                {slugProblem ? t("Use 3 to 40 lower-case letters, numbers or dashes, not starting or ending with a dash.", "Gunakan 3 sampai 40 huruf kecil, angka, atau tanda hubung, tidak diawali atau diakhiri tanda hubung.") : t("Short and easy to type. Changing it later breaks links you already shared.", "Pendek dan mudah diketik. Mengubahnya nanti membuat tautan yang sudah dibagikan tidak berlaku.")}
              </p>
            </div>

            <label className="block text-sm font-semibold text-ink">
              {t("Tagline (optional)", "Slogan (opsional)")}
              <input className="input-field" maxLength={160} placeholder={t("e.g. Long-lasting local perfume", "mis. Parfum lokal tahan lama")} value={form.tagline} onChange={(event) => setForm({ ...form, tagline: event.target.value })} />
            </label>

            <label className="block text-sm font-semibold text-ink">
              {t("WhatsApp number for customers", "Nomor WhatsApp untuk pelanggan")}
              <input className="input-field" inputMode="tel" maxLength={20} placeholder="0812 3456 7890" value={form.whatsapp} onChange={(event) => setForm({ ...form, whatsapp: event.target.value })} />
              <span className="mt-1 block text-xs font-normal leading-5 text-muted">{t("After ordering, customers can send you the order on WhatsApp with one tap.", "Setelah memesan, pelanggan bisa mengirim pesanannya ke WhatsApp Anda dengan sekali ketuk.")}</span>
            </label>

            <fieldset>
              <legend className="text-sm font-semibold text-ink">{t("How customers get their order", "Cara pelanggan menerima pesanan")}</legend>
              <div className="mt-2 flex flex-wrap gap-5">
                <label className="flex items-center gap-2 text-sm"><input checked={form.pickup} type="checkbox" onChange={(event) => setForm({ ...form, pickup: event.target.checked })} />{t("Pickup at the shop", "Ambil di toko")}</label>
                <label className="flex items-center gap-2 text-sm"><input checked={form.delivery} type="checkbox" onChange={(event) => setForm({ ...form, delivery: event.target.checked })} />{t("Delivery", "Dikirim")}</label>
              </div>
              {!form.pickup && !form.delivery ? <p className="mt-1 text-xs text-brand-strong">{t("Choose at least one.", "Pilih minimal satu.")}</p> : null}
            </fieldset>

            {form.delivery ? (
              <div className="grid gap-5 sm:grid-cols-2">
                <label className="block text-sm font-semibold text-ink">
                  {t("Delivery fee", "Ongkos kirim")} ({currency})
                  <input className="input-field" min="0" placeholder="0" step="any" type="number" value={feeDrafts.fee ?? money(form.deliveryFee)} onBlur={() => setFeeDrafts({ ...feeDrafts, fee: undefined })} onChange={(event) => { setFeeDrafts({ ...feeDrafts, fee: event.target.value }); setForm({ ...form, deliveryFee: toRupiah(event.target.value) }); }} />
                  <span className="mt-1 block text-xs font-normal leading-5 text-muted">
                    {form.deliveryFee > 0
                      ? t(`${formatMoney(form.deliveryFee)} is added to each delivery order, after tax.`, `${formatMoney(form.deliveryFee)} ditambahkan ke setiap pesanan kirim, setelah pajak.`)
                      : t("Leave empty if delivery is free or you agree the cost on WhatsApp.", "Kosongkan jika gratis ongkir atau ongkir disepakati lewat WhatsApp.")}
                  </span>
                </label>
                <label className="block text-sm font-semibold text-ink">
                  {t("Free delivery from", "Gratis ongkir mulai")} ({currency})
                  <input className="input-field" disabled={!form.deliveryFee} min="0" placeholder="0" step="any" type="number" value={feeDrafts.freeFrom ?? money(form.freeDeliveryFrom)} onBlur={() => setFeeDrafts({ ...feeDrafts, freeFrom: undefined })} onChange={(event) => { setFeeDrafts({ ...feeDrafts, freeFrom: event.target.value }); setForm({ ...form, freeDeliveryFrom: toRupiah(event.target.value) }); }} />
                  <span className="mt-1 block text-xs font-normal leading-5 text-muted">
                    {form.deliveryFee > 0 && form.freeDeliveryFrom > 0
                      ? t(`Orders of ${formatMoney(form.freeDeliveryFrom)} or more (before tax) are delivered free.`, `Pesanan ${formatMoney(form.freeDeliveryFrom)} atau lebih (sebelum pajak) gratis ongkir.`)
                      : t("Leave empty if every delivery pays the fee.", "Kosongkan jika setiap pengiriman dikenai ongkir.")}
                  </span>
                </label>
              </div>
            ) : null}

            <label className="block text-sm font-semibold text-ink">
              {t("Instructions shown at checkout", "Petunjuk saat checkout")}
              <textarea className="input-field min-h-24 resize-y" maxLength={1000} placeholder={t("e.g. Pay by transfer to BCA 123 456 7890 (Vinoux Fragrances). Pickup at Jl. Melati 12, 10:00-21:00. We deliver in Jakarta and tell you the delivery cost on WhatsApp.", "mis. Transfer ke BCA 123 456 7890 a.n. Vinoux Fragrances. Ambil di Jl. Melati 12, 10.00-21.00. Pengiriman area Jakarta; ongkir kami infokan lewat WhatsApp.")} value={form.instructions} onChange={(event) => setForm({ ...form, instructions: event.target.value })} />
            </label>

            <button className="primary-btn w-full py-3 text-sm sm:w-auto sm:px-8" disabled={isSaving || slugProblem || (!form.pickup && !form.delivery)} type="submit">{saved ? t("Save settings", "Simpan pengaturan") : t("Create the online store", "Buat toko online")}</button>
          </div>
        </form>

        <section className="surface p-5 sm:p-6">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-2xl font-semibold tracking-tight">{t("Products on the store", "Produk di toko")}</h2>
              <p className="mt-1 text-sm text-muted">{t(`${onlineCount} of ${products.length} products are shown. Price, promo and stock come from your catalog; products out of stock show as sold out.`, `${onlineCount} dari ${products.length} produk ditampilkan. Harga, promo, dan stok mengikuti katalog; produk yang stoknya habis tampil sebagai habis.`)}</p>
            </div>
            {productStatus ? <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(productStatus)}</span> : null}
          </div>
          <label className="sr-only" htmlFor="online-search">{t("Search products", "Cari produk")}</label>
          <input className="input-field mb-2 mt-0" id="online-search" placeholder={t("Search products", "Cari produk")} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />

          {products.length === 0 ? <p className="py-4 text-sm text-muted">{t("No products yet. Add them in the ", "Belum ada produk. Tambahkan di ")}<Link className="font-semibold text-ink underline" href="/catalog">{t("catalog", "katalog")}</Link>.</p> : null}
          <ul className="divide-y divide-ink/10">
            {shown.map((product) => {
              const draft = listingOf(product.id);
              return (
                <li className="grid gap-3 py-4 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto] sm:items-start" key={product.id}>
                  <label className="flex min-w-0 items-start gap-3">
                    <input checked={draft.sellOnline} className="mt-1" type="checkbox" onChange={(event) => setDrafts({ ...drafts, [product.id]: { ...draft, sellOnline: event.target.checked } })} />
                    <span className="min-w-0">
                      <span className="block font-semibold text-ink">{product.name}</span>
                      <span className="block text-xs text-muted">{product.category || t("No category", "Tanpa kategori")} · {formatMoney(product.price)} · {t(`${product.stock} in stock`, `stok ${product.stock}`)}</span>
                    </span>
                  </label>
                  <div className="min-w-0">
                    <label className="sr-only" htmlFor={`desc-${product.id}`}>{t(`Description of ${product.name}`, `Deskripsi ${product.name}`)}</label>
                    <textarea className="input-field mt-0 min-h-16 resize-y text-sm" disabled={!draft.sellOnline} id={`desc-${product.id}`} maxLength={1000} placeholder={t("What customers see (optional): notes, size, how long it lasts", "Yang dilihat pelanggan (opsional): aroma, ukuran, ketahanan")} value={draft.description} onChange={(event) => setDrafts({ ...drafts, [product.id]: { ...draft, description: event.target.value } })} />
                  </div>
                  <button className="secondary-btn px-4 py-2 text-xs sm:mt-1" disabled={isSaving || !isChanged(product.id)} onClick={() => void saveProduct(product)} type="button">{t("Save", "Simpan")}</button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </main>
  );
}
