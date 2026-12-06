"use client";

// The public online store: the products the shop put online, a basket and checkout. Visitors
// are not signed in; everything goes through the online store functions in the database.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, use, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { LanguageSwitch } from "@/components/locale-controls";
import { text, useLocale, type Text } from "@/lib/locale";
import { deliveryFeeFor, getStorefront, onlineTotals, placeOnlineOrder, rupiah, type Fulfilment, type Storefront, type StorefrontProduct } from "@/lib/online-store/repository";
import { buyGetOffer, freeUnits, type ProductPromo } from "@/lib/promos/repository";
import { shopClock } from "@/lib/settings/repository";
import { whatsappLink } from "@/lib/whatsapp";

type Basket = Record<string, number>;
type LastOrder = { id: string; number: string };

// Kept in the visitor's own browser only: their basket, their details, and their last order.
const basketKey = (slug: string) => `biznizer.shop.${slug}.basket`;
const lastOrderKey = (slug: string) => `biznizer.shop.${slug}.last-order`;
const BUYER_KEY = "biznizer.shop.buyer";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing or storage full: the page still works, it just does not remember.
  }
}

export default function ShopPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const router = useRouter();
  const { t, tx } = useLocale();
  const [store, setStore] = useState<Storefront | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<Text | null>(null);
  const [basket, setBasket] = useState<Basket>({});
  const [lastOrder, setLastOrder] = useState<LastOrder | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", phone: "", fulfilment: "pickup" as Fulfilment, address: "", note: "" });
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Text | null>(null);
  // One id per checkout, so pressing again (or a retry) cannot make a second order.
  const pendingOrderId = useRef<string | null>(null);
  const checkoutRef = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    try {
      const shop = await getStorefront(slug);
      setStore(shop);
      if (shop) {
        document.title = shop.name;
        const saved = readJson<Basket>(basketKey(slug), {});
        // Only products still on sale, never more than are left.
        setBasket(Object.fromEntries(Object.entries(saved).flatMap(([id, quantity]) => {
          const product = shop.products.find((row) => row.id === id);
          return product && product.available > 0 ? [[id, Math.min(quantity, product.available)]] : [];
        })));
        const buyer = readJson<{ name?: string; phone?: string }>(BUYER_KEY, {});
        setForm((current) => ({ ...current, name: current.name || buyer.name || "", phone: current.phone || buyer.phone || "", fulfilment: shop.pickup ? "pickup" : "delivery" }));
        setLastOrder(readJson<LastOrder | null>(lastOrderKey(slug), null));
      }
    } catch (error) {
      setLoadError(error instanceof Error ? text(error.message) : text("Could not open the shop.", "Gagal membuka toko."));
    } finally {
      setLoaded(true);
    }
  }, [slug]);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  function changeBasket(product: StorefrontProduct, quantity: number) {
    pendingOrderId.current = null;
    setProblem(null);
    setBasket((current) => {
      const next = { ...current };
      const clamped = Math.max(0, Math.min(quantity, product.available, 99));
      if (clamped === 0) delete next[product.id];
      else next[product.id] = clamped;
      writeJson(basketKey(slug), next);
      return next;
    });
  }

  const products = useMemo(() => store?.products ?? [], [store]);
  const categories = useMemo(() => Array.from(new Set(products.map((product) => product.category).filter((name): name is string => Boolean(name)))), [products]);
  const shown = products.filter((product) => (!category || product.category === category) && (!search.trim() || `${product.name} ${product.description} ${product.category ?? ""}`.toLowerCase().includes(search.trim().toLowerCase())));
  const lines = products.filter((product) => basket[product.id]).map((product) => ({ product, quantity: basket[product.id] }));
  const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0);
  // "Buy X get Y" offers: the same sums the shop's database does when the order is placed.
  // The shop sends only the offers running now, so the visitor's clock does not decide anything.
  const now = shopClock();
  const offers = useMemo(() => store?.offers ?? [], [store]);
  const offerName = (promo: ProductPromo) => promo.name || t(`Buy ${promo.buyQty} get ${promo.getQty}`, `Beli ${promo.buyQty} gratis ${promo.getQty}`);
  const free = freeUnits(lines.map(({ product, quantity }) => ({ key: product.id, productId: product.id, categoryId: product.categoryId, unitPrice: product.unitPrice, normalPrice: product.price, quantity })), offers, now);
  const freeCount = (productId: string) => free.get(productId)?.free ?? 0;
  const itemsTotal = lines.reduce((sum, line) => sum + (line.quantity - freeCount(line.product.id)) * line.product.unitPrice, 0);
  // The delivery fee goes on top of the goods, after tax, as the shop's database adds it.
  const chargesDelivery = Boolean(store && form.fulfilment === "delivery" && store.deliveryFee > 0);
  const fee = store ? deliveryFeeFor(itemsTotal, form.fulfilment, store) : 0;
  const totals = store ? onlineTotals(itemsTotal, store.taxPct, store.roundingStep, fee) : { tax: 0, rounding: 0, deliveryFee: 0, total: 0 };
  // How much more the goods need for free delivery; 0 when there is no such offer or it is reached.
  const toFreeDelivery = store && form.fulfilment === "delivery" && store.deliveryFee > 0 && store.freeDeliveryFrom > 0 ? Math.max(store.freeDeliveryFrom - itemsTotal, 0) : 0;

  async function handleOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!store) return;
    setSending(true);
    setProblem(null);
    pendingOrderId.current ??= crypto.randomUUID();
    const orderId = pendingOrderId.current;
    try {
      const number = await placeOnlineOrder(slug, orderId, { ...form, items: lines.map((line) => ({ productId: line.product.id, quantity: line.quantity })) });
      writeJson(BUYER_KEY, { name: form.name.trim(), phone: form.phone.trim() });
      writeJson(lastOrderKey(slug), { id: orderId, number });
      writeJson(basketKey(slug), {});
      pendingOrderId.current = null;
      router.push(`/shop/${slug}/order/${orderId}`);
    } catch (error) {
      setProblem(error instanceof Error ? text(error.message) : text("The order could not be sent. Please try again.", "Pesanan gagal dikirim. Silakan coba lagi."));
      setSending(false);
    }
  }

  const availability = (product: StorefrontProduct) => {
    if (product.available <= 0) return <span className="text-xs font-semibold text-brand-strong">{t("Sold out", "Habis")}</span>;
    if (product.available <= 5) return <span className="text-xs font-semibold text-gold">{t(`Only ${product.available} left`, `Sisa ${product.available}`)}</span>;
    return <span className="text-xs font-semibold text-success">{t("In stock", "Tersedia")}</span>;
  };

  const header = (
    <header className="border-b border-ink/10 bg-white/60 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight text-ink">{store?.name ?? t("Online shop", "Toko online")}</h1>
          {store?.tagline ? <p className="mt-0.5 text-sm text-muted">{store.tagline}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {store?.whatsapp ? <a className="secondary-btn px-3 py-2 text-xs" href={whatsappLink(store.whatsapp, t(`Hi ${store.name}, I have a question.`, `Halo ${store.name}, saya mau bertanya.`))} rel="noopener noreferrer" target="_blank">{t("Chat on WhatsApp", "Chat WhatsApp")}</a> : null}
          <div className="w-56"><LanguageSwitch /></div>
        </div>
      </div>
    </header>
  );

  if (!loaded) {
    return <main className="min-h-screen text-ink">{header}<p className="mx-auto max-w-6xl px-4 py-10 text-sm text-muted sm:px-6">{t("Opening the shop...", "Membuka toko...")}</p></main>;
  }

  if (!store) {
    return (
      <main className="min-h-screen text-ink">
        {header}
        <div className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
          <h2 className="text-2xl font-semibold">{t("This shop is not open online", "Toko ini belum buka online")}</h2>
          <p className="mt-3 text-sm leading-6 text-muted">{loadError ? tx(loadError) : t("The link may be wrong, or the shop has switched its online store off for now.", "Tautannya mungkin salah, atau toko online-nya sedang tutup.")}</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen pb-24 text-ink lg:pb-10">
      {header}

      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-label={t("Products", "Produk")} className="min-w-0">
          {lastOrder ? (
            <Link className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-ink/10 bg-white/70 px-4 py-3 text-sm hover:bg-white" href={`/shop/${slug}/order/${lastOrder.id}`}>
              <span>{t(`Your order ${lastOrder.number}`, `Pesanan Anda ${lastOrder.number}`)}</span>
              <span className="font-semibold text-brand-strong">{t("See its status →", "Lihat statusnya →")}</span>
            </Link>
          ) : null}

          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <label className="sr-only" htmlFor="shop-search">{t("Search", "Cari")}</label>
            <input className="field w-full px-3 py-2.5 text-sm outline-none sm:max-w-xs" id="shop-search" placeholder={t("Search the shop", "Cari di toko")} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
            {categories.length > 1 ? (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("Categories", "Kategori")}>
                <button aria-pressed={category === null} className={`pill text-xs ${category === null ? "bg-ink text-white" : "bg-white/70 text-ink hover:bg-white"}`} onClick={() => setCategory(null)} type="button">{t("All", "Semua")}</button>
                {categories.map((name) => <button aria-pressed={category === name} className={`pill text-xs ${category === name ? "bg-ink text-white" : "bg-white/70 text-ink hover:bg-white"}`} key={name} onClick={() => setCategory(name)} type="button">{name}</button>)}
              </div>
            ) : null}
          </div>

          {shown.length === 0 ? <p className="surface p-8 text-sm text-muted">{products.length === 0 ? t("Nothing is for sale online yet.", "Belum ada produk yang dijual online.") : t("Nothing matches your search.", "Tidak ada yang cocok.")}</p> : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((product) => {
                const quantity = basket[product.id] ?? 0;
                const onSale = product.unitPrice < product.price;
                const offer = onSale ? null : buyGetOffer(offers, product, now);
                return (
                  <article className="surface flex flex-col p-4" key={product.id}>
                    <div className="flex items-start justify-between gap-2">
                      {product.category ? <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-subtle">{product.category}</p> : <span />}
                      {offer ? <span className="shrink-0 rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-semibold text-success">{offerName(offer)}</span> : null}
                    </div>
                    <h2 className="mt-1 text-lg font-semibold text-ink">{product.name}</h2>
                    {product.description ? <p className="mt-1 whitespace-pre-line text-sm leading-6 text-muted">{product.description}</p> : null}
                    <div className="mt-auto pt-4">
                      <div className="flex items-end justify-between gap-2">
                        <div>
                          <p className="text-lg font-semibold text-ink">{rupiah(product.unitPrice)}</p>
                          {onSale ? <p className="text-xs text-muted"><span className="line-through">{rupiah(product.price)}</span>{product.promoName ? <span className="ml-1 font-semibold text-success">{product.promoName}</span> : null}</p> : null}
                        </div>
                        {availability(product)}
                      </div>
                      {quantity === 0 ? (
                        <button className="primary-btn mt-3 w-full py-2.5 text-sm" disabled={product.available <= 0} onClick={() => changeBasket(product, 1)} type="button">{product.available > 0 ? t("Add to basket", "Tambah ke keranjang") : t("Sold out", "Habis")}</button>
                      ) : (
                        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-ink/10 bg-white/70 p-1">
                          <button aria-label={t(`One less ${product.name}`, `Kurangi ${product.name}`)} className="h-9 w-9 rounded-lg text-lg font-semibold hover:bg-white" onClick={() => changeBasket(product, quantity - 1)} type="button">−</button>
                          <span aria-live="polite" className="text-sm font-semibold">{t(`${quantity} in basket`, `${quantity} di keranjang`)}</span>
                          <button aria-label={t(`One more ${product.name}`, `Tambah ${product.name}`)} className="h-9 w-9 rounded-lg text-lg font-semibold hover:bg-white disabled:opacity-40" disabled={quantity >= product.available} onClick={() => changeBasket(product, quantity + 1)} type="button">+</button>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <aside className="lg:sticky lg:top-6 lg:h-fit" ref={checkoutRef}>
          <form className="surface p-5" onSubmit={(event) => void handleOrder(event)}>
            <h2 className="text-xl font-semibold text-ink">{t("Your basket", "Keranjang Anda")}</h2>
            {lines.length === 0 ? <p className="mt-3 text-sm text-muted">{t("Add something to start an order.", "Tambahkan produk untuk mulai memesan.")}</p> : (
              <ul className="mt-3 divide-y divide-ink/10 text-sm">
                {lines.map(({ product, quantity }) => {
                  const given = free.get(product.id);
                  return (
                  <li className="flex items-center justify-between gap-3 py-2.5" key={product.id}>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-ink">{product.name}</span>
                      <span className="text-xs text-muted">{quantity} × {rupiah(product.unitPrice)}</span>
                      {given ? <span className="block text-xs font-semibold text-success">{t(`${given.free} free`, `${given.free} gratis`)} · {offerName(given.promo)}</span> : null}
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="font-semibold">{rupiah((quantity - (given?.free ?? 0)) * product.unitPrice)}</span>
                      <button aria-label={t(`Remove ${product.name}`, `Hapus ${product.name}`)} className="rounded-lg px-2 py-1 text-xs font-semibold text-brand-strong hover:bg-danger-soft" onClick={() => changeBasket(product, 0)} type="button">×</button>
                    </span>
                  </li>
                  );
                })}
              </ul>
            )}

            {lines.length > 0 ? (
              <>
                <dl className="mt-3 space-y-1 border-t border-ink/10 pt-3 text-sm">
                  <div className="flex justify-between"><dt className="text-muted">{t(`Items (${itemCount})`, `Barang (${itemCount})`)}</dt><dd>{rupiah(itemsTotal)}</dd></div>
                  {totals.tax ? <div className="flex justify-between"><dt className="text-muted">{t(`Tax ${store.taxPct}%`, `Pajak ${store.taxPct}%`)}</dt><dd>{rupiah(totals.tax)}</dd></div> : null}
                  {totals.rounding ? <div className="flex justify-between"><dt className="text-muted">{t("Rounding", "Pembulatan")}</dt><dd>{rupiah(totals.rounding)}</dd></div> : null}
                  {chargesDelivery ? <div className="flex justify-between"><dt className="text-muted">{t("Delivery", "Ongkir")}</dt><dd className={fee ? "" : "font-semibold text-success"}>{fee ? rupiah(fee) : t("Free", "Gratis")}</dd></div> : null}
                  <div className="flex justify-between text-base font-semibold"><dt>{t("Total", "Total")}</dt><dd>{rupiah(totals.total)}</dd></div>
                </dl>
                {toFreeDelivery > 0 ? <p className="mt-2 rounded-xl bg-success-soft px-3 py-2 text-xs font-semibold text-success">{t(`Add ${rupiah(toFreeDelivery)} more for free delivery`, `Tambah ${rupiah(toFreeDelivery)} lagi untuk gratis ongkir`)}</p> : null}

                <div className="mt-5 space-y-3">
                  {store.pickup && store.delivery ? (
                    <div className="segmented flex text-sm" role="group" aria-label={t("Pickup or delivery", "Ambil atau kirim")}>
                      <button aria-pressed={form.fulfilment === "pickup"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, fulfilment: "pickup" })} type="button">{t("I'll pick it up", "Ambil sendiri")}</button>
                      <button aria-pressed={form.fulfilment === "delivery"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, fulfilment: "delivery" })} type="button">{t("Deliver it", "Kirim ke alamat")}</button>
                    </div>
                  ) : <p className="text-sm font-semibold text-ink">{store.pickup ? t("Pickup at the shop", "Ambil di toko") : t("Delivered to you", "Dikirim ke alamat Anda")}</p>}
                  <label className="block text-sm font-semibold text-ink">{t("Your name", "Nama Anda")}<input autoComplete="name" className="input-field" maxLength={100} required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
                  <label className="block text-sm font-semibold text-ink">{t("WhatsApp number", "Nomor WhatsApp")}<input autoComplete="tel" className="input-field" inputMode="tel" placeholder="0812 3456 7890" required value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></label>
                  {form.fulfilment === "delivery" ? <label className="block text-sm font-semibold text-ink">{t("Delivery address", "Alamat pengiriman")}<textarea autoComplete="street-address" className="input-field min-h-20" maxLength={500} required value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} /></label> : null}
                  <label className="block text-sm font-semibold text-ink">{t("Note (optional)", "Catatan (opsional)")}<input className="input-field" maxLength={500} placeholder={t("e.g. gift wrap, best time to deliver", "mis. bungkus kado, jam pengiriman")} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></label>
                </div>

                {store.instructions ? <p className="mt-4 whitespace-pre-line rounded-xl bg-brand-soft/60 px-3 py-2 text-xs leading-5 text-ink">{store.instructions}</p> : null}
                <p className="mt-3 text-xs leading-5 text-muted">{form.fulfilment === "delivery" && !chargesDelivery ? t("The shop confirms your order and the delivery cost on WhatsApp.", "Toko akan mengonfirmasi pesanan dan ongkos kirim lewat WhatsApp.") : t("The shop confirms your order on WhatsApp.", "Toko akan mengonfirmasi pesanan lewat WhatsApp.")}</p>
                {problem ? <p aria-live="assertive" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-brand-strong">{tx(problem)}</p> : null}
                <button className="primary-btn mt-4 w-full py-3.5" disabled={sending} type="submit">{sending ? t("Sending...", "Mengirim...") : t(`Place order · ${rupiah(totals.total)}`, `Pesan · ${rupiah(totals.total)}`)}</button>
              </>
            ) : null}
          </form>
        </aside>
      </div>

      {itemCount > 0 ? (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-ink/10 bg-white/90 px-4 py-3 backdrop-blur lg:hidden">
          <button className="primary-btn flex w-full items-center justify-between px-4 py-3 text-sm" onClick={() => checkoutRef.current?.scrollIntoView({ behavior: "smooth" })} type="button">
            <span>{t(`${itemCount} in basket`, `${itemCount} di keranjang`)}</span>
            <span>{t(`Checkout · ${rupiah(totals.total)}`, `Bayar · ${rupiah(totals.total)}`)}</span>
          </button>
        </div>
      ) : null}
    </main>
  );
}
