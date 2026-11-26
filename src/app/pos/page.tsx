"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { bundleLines, getBundles, regularPrice, type Bundle } from "@/lib/bundles/repository";
import { getCachedCatalog, refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { createCustomer, getCustomers, type Customer } from "@/lib/customers/repository";
import { offlineDatabase } from "@/lib/offline/database";
import { cartTotals, recordSale, toSalePayload, type CartLine, type PaymentMethod } from "@/lib/sales/repository";
import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";

const stepClass = "flex h-7 w-7 items-center justify-center rounded-lg border border-ink/10 bg-white/60 text-sm font-semibold text-ink hover:bg-white disabled:opacity-40";

export default function PointOfSale() {
  const router = useRouter();
  const { formatMoney, paymentLabel, t, tx } = useLocale();
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [bundles, setBundles] = useState<Bundle[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [newCustomer, setNewCustomer] = useState<{ name: string; phone: string } | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [pendingSales, setPendingSales] = useState(0);
  const [catalogStatus, setCatalogStatus] = useState<"loading" | "ready" | "cached">("loading");
  const [saleStatus, setSaleStatus] = useState<Text | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [accessNotice, setAccessNotice] = useState<Text | null>(null);
  const syncInProgress = useRef(false);

  const refreshQueuedCount = useCallback(async () => {
    const queued = await offlineDatabase.pendingSales.toArray();
    const count = queued.length;
    setPendingSales(count);
    return count;
  }, []);

  const syncPendingSales = useCallback(async () => {
    if (syncInProgress.current || !window.navigator.onLine) return;
    syncInProgress.current = true;

    try {
      await offlineDatabase.pendingSales.where("syncStatus").equals("syncing").modify({ syncStatus: "pending" });
      const queuedSales = await offlineDatabase.pendingSales.toArray();
      for (const queuedSale of queuedSales) {
        if (queuedSale.syncStatus !== "pending" && queuedSale.syncStatus !== "failed") continue;
        try {
          await offlineDatabase.pendingSales.update(queuedSale.id, { syncStatus: "syncing" });
          await recordSale(queuedSale.payload);
          await offlineDatabase.pendingSales.delete(queuedSale.id);
        } catch {
          await offlineDatabase.pendingSales.update(queuedSale.id, { syncStatus: "failed" });
        }
      }
    } finally {
      syncInProgress.current = false;
      await refreshQueuedCount();
    }
  }, [refreshQueuedCount]);

  useEffect(() => {
    const accessTask = window.setTimeout(() => {
      if (new URLSearchParams(window.location.search).get("access") === "restricted") {
        setAccessNotice(text("That workspace is restricted for your current role.", "Halaman itu tidak tersedia untuk peran Anda."));
        router.replace("/pos");
      }
    }, 0);
    return () => window.clearTimeout(accessTask);
  }, [router]);

  useEffect(() => {
    const updateConnection = () => setIsOnline(window.navigator.onLine);
    const loadCatalog = async () => {
      const cachedCatalog = await getCachedCatalog();
      setProducts(cachedCatalog);
      setCatalogStatus("cached");

      if (window.navigator.onLine) {
        try {
          const liveCatalog = await refreshCatalog();
          setProducts(liveCatalog);
          setCatalogStatus("ready");
        } catch {
          // Cached catalog remains available when the network or Supabase is unavailable.
        }
      }
    };
    // Bundles and customers are extras: if they cannot load (offline), the till still sells products.
    const loadExtras = async () => {
      const [bundleRows, customerRows] = await Promise.allSettled([getBundles(), getCustomers()]);
      if (bundleRows.status === "fulfilled") setBundles(bundleRows.value.filter((bundle) => bundle.active));
      if (customerRows.status === "fulfilled") setCustomers(customerRows.value);
    };

    updateConnection();
    void loadCatalog();
    void loadExtras();
    const countTask = window.setTimeout(() => void refreshQueuedCount(), 0);
    const syncTask = window.setTimeout(() => void syncPendingSales(), 0);
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);
    const handleOnline = () => void syncPendingSales();
    window.addEventListener("online", handleOnline);

    return () => {
      window.removeEventListener("online", updateConnection);
      window.removeEventListener("offline", updateConnection);
      window.removeEventListener("online", handleOnline);
      window.clearTimeout(countTask);
      window.clearTimeout(syncTask);
    };
  }, [refreshQueuedCount, syncPendingSales]);

  const customer = customers.find((row) => row.id === customerId) ?? null;
  const totals = cartTotals(cart, customer?.discountPct ?? 0);
  const units = cart.reduce((sum, line) => sum + line.quantity, 0);

  /** How many of a product are already in the cart, alone and inside bundles. */
  const inCart = useCallback((productId: string, lines: CartLine[]) => lines.filter((line) => line.productId === productId).reduce((sum, line) => sum + line.quantity, 0), []);
  const stockLeft = (product: CatalogProduct) => product.stock - inCart(product.id, cart);

  /** Cart rows in display order: single products, and each bundle as one group. */
  const groups = useMemo(() => {
    const rows: Array<{ key: string; bundleName?: string; lines: CartLine[] }> = [];
    for (const line of cart) {
      const group = line.bundleKey ? rows.find((row) => row.key === line.bundleKey) : undefined;
      if (group) group.lines.push(line);
      else rows.push({ key: line.bundleKey ?? line.key, bundleName: line.bundleName, lines: [line] });
    }
    return rows;
  }, [cart]);

  function addToCart(product: CatalogProduct) {
    setSaleStatus(null);
    setCart((current) => {
      if (inCart(product.id, current) >= product.stock) return current;
      const existing = current.find((line) => line.productId === product.id && !line.bundleKey);
      if (existing) return current.map((line) => (line === existing ? { ...line, quantity: line.quantity + 1 } : line));
      return [...current, { key: crypto.randomUUID(), productId: product.id, name: product.name, quantity: 1, unitPrice: product.price }];
    });
  }

  function changeQuantity(line: CartLine, delta: number) {
    setCart((current) => {
      const product = products.find((row) => row.id === line.productId);
      if (delta > 0 && product && inCart(product.id, current) >= product.stock) return current;
      return current.flatMap((row) => (row.key !== line.key ? [row] : row.quantity + delta <= 0 ? [] : [{ ...row, quantity: row.quantity + delta }]));
    });
  }

  function addBundle(bundle: Bundle) {
    setSaleStatus(null);
    const lines = bundleLines(bundle, products);
    if (!lines) {
      setSaleStatus(text(`${bundle.name} has a product that no longer exists. Fix it on the Bundles page.`, `${bundle.name} berisi produk yang sudah tidak ada. Perbaiki di halaman Paket.`));
      return;
    }
    const short = lines.find((line) => inCart(line.product.id, cart) + line.quantity > line.product.stock);
    if (short) {
      setSaleStatus(text(`Not enough ${short.product.name} in stock for ${bundle.name}.`, `Stok ${short.product.name} tidak cukup untuk ${bundle.name}.`));
      return;
    }
    const bundleKey = crypto.randomUUID();
    setCart((current) => [...current, ...lines.map((line) => ({ key: crypto.randomUUID(), productId: line.product.id, name: line.product.name, quantity: line.quantity, unitPrice: line.unitPrice, bundleKey, bundleName: bundle.name }))]);
  }

  const removeGroup = (key: string) => setCart((current) => current.filter((line) => (line.bundleKey ?? line.key) !== key));

  async function addCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newCustomer) return;
    try {
      const created = await createCustomer({ name: newCustomer.name, phone: newCustomer.phone, notes: "", discountPct: 0 });
      setCustomers((current) => [...current, created].sort((left, right) => left.name.localeCompare(right.name)));
      setCustomerId(created.id);
      setNewCustomer(null);
    } catch (error) {
      setSaleStatus(error instanceof Error ? text(error.message) : text("Could not add the customer.", "Gagal menambah pelanggan."));
    }
  }

  async function startSale() {
    if (cart.length === 0) return;

    const payload = toSalePayload(crypto.randomUUID(), cart, paymentMethod, customer);
    setSaleStatus(isOnline ? text("Recording sale...", "Mencatat penjualan...") : text("Saving sale offline...", "Menyimpan penjualan offline..."));

    try {
      if (!isOnline) throw new Error("offline");
      await recordSale(payload);
      setSaleStatus(text("Sale recorded", "Penjualan tercatat"));
      // Show the new stock levels straight away; if this fails the sale is still recorded.
      void refreshCatalog().then(setProducts).catch(() => undefined);
    } catch {
      await offlineDatabase.pendingSales.put({
        id: payload.saleId,
        createdAt: new Date().toISOString(),
        payload,
        syncStatus: "pending",
      });
      await refreshQueuedCount();
      setSaleStatus(text("Sale queued for sync", "Penjualan menunggu sinkronisasi"));
    }
    setCart([]);
    setCustomerId("");
  }

  async function retryPendingSales() {
    setSaleStatus(text("Syncing queued sales...", "Menyinkronkan penjualan tertunda..."));
    await syncPendingSales();
    const remaining = await refreshQueuedCount();
    setSaleStatus(remaining > 0 ? text("Some sales still need attention", "Beberapa penjualan masih perlu dicek") : text("Sync complete", "Sinkronisasi selesai"));
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav
        title={t("Point of sale", "Kasir")}
        subtitle={t("Main store", "Toko utama")}
        right={
          <>
            <span className={`pill ${isOnline ? "bg-success-soft text-success" : "bg-danger-soft text-brand-strong"}`}>
              <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
              {isOnline ? "Online" : "Offline"}
            </span>
            <span className="pill bg-brand-soft text-brand-strong">{pendingSales} {t("queued", "tertunda")}</span>
            {pendingSales > 0 ? <button className="nav-link text-brand-strong" onClick={() => void retryPendingSales()} type="button">{t("Sync now", "Sinkronkan")}</button> : null}
          </>
        }
      />

      <div className="mx-auto grid grid-cols-1 max-w-7xl gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_380px]">
        {accessNotice ? <p className="col-span-full rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{tx(accessNotice)}</p> : null}

        <section className="surface min-w-0 p-5 sm:p-6">
          {bundles.length > 0 ? (
            <div className="mb-6">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-sm font-bold uppercase tracking-[0.16em] text-muted">{t("Bundles", "Paket")}</h2>
                <Link className="text-xs font-semibold text-brand-strong underline-offset-2 hover:underline" href="/bundles">{t("Manage bundles", "Kelola paket")}</Link>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {bundles.map((bundle) => {
                  const regular = regularPrice(bundle, products);
                  return (
                    <button className="inset-panel flex items-center justify-between gap-3 p-4 text-left transition hover:-translate-y-0.5 hover:border-brand" key={bundle.id} onClick={() => addBundle(bundle)} type="button">
                      <span className="min-w-0">
                        <span className="block font-semibold text-ink">{bundle.name}</span>
                        <span className="mt-1 block truncate text-xs text-muted">{bundle.items.map((item) => `${item.quantity}× ${products.find((product) => product.id === item.productId)?.name ?? "?"}`).join(", ")}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-semibold text-ink">{formatMoney(bundle.price)}</span>
                        {regular > bundle.price ? <span className="block text-xs text-muted line-through">{formatMoney(regular)}</span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="mb-5 flex items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Main store", "Toko utama")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight text-ink">{t("Choose a product", "Pilih produk")}</h2>
            </div>
            <span className="rounded-full bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-strong">{products.length} {t("available", "tersedia")}</span>
          </div>

          <div className="mb-4 text-xs font-medium uppercase tracking-[0.16em] text-muted">
            {catalogStatus === "loading" ? t("Loading catalog...", "Memuat katalog...") : catalogStatus === "cached" ? t("Using cached catalog", "Memakai katalog tersimpan") : t("Catalog synced", "Katalog tersinkron")}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {products.map((product) => (
              <button className="group inset-panel p-4 text-left transition duration-200 hover:-translate-y-0.5 hover:border-brand hover:shadow-[0_10px_24px_rgba(199,92,59,0.08)] disabled:cursor-not-allowed disabled:opacity-40" disabled={stockLeft(product) <= 0} key={product.id} onClick={() => addToCart(product)}>
                <div className="flex aspect-[4/3] items-end rounded-xl bg-[#efe4d8] p-4 text-4xl font-semibold text-brand transition group-hover:bg-[#f3d7c8]">{product.name.slice(0, 1)}</div>
                <p className="mt-4 text-[11px] font-bold uppercase tracking-[0.2em] text-subtle">{product.category === "Uncategorized" ? t("Uncategorized", "Tanpa kategori") : product.category}</p>
                <div className="mt-2 flex items-center justify-between gap-4">
                  <span className="font-semibold text-ink">{product.name}</span>
                  <span className="text-sm font-medium text-ink">{formatMoney(product.price)}</span>
                </div>
                <p className="mt-2 text-xs text-muted">{product.stock === 0 ? t("Out of stock", "Stok habis") : t(`${product.stock} in stock`, `Stok ${product.stock}`)} · {product.sku}</p>
              </button>
            ))}
          </div>
        </section>

        <aside className="surface flex h-fit flex-col p-5 sm:p-6 xl:sticky xl:top-24">
          <div className="flex items-center justify-between border-b border-ink/10 pb-4">
            <h2 className="text-xl font-semibold text-ink">{t("Current sale", "Penjualan saat ini")}</h2>
            <span className="rounded-full bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-strong">{units} {t("items", "item")}</span>
          </div>

          <div className="border-b border-ink/10 py-4">
            <label className="block text-xs font-bold uppercase tracking-[0.16em] text-muted" htmlFor="pos-customer">{t("Customer", "Pelanggan")}</label>
            {newCustomer ? (
              <form className="mt-2 space-y-2" onSubmit={(event) => void addCustomer(event)}>
                <input aria-label={t("Customer name", "Nama pelanggan")} autoFocus required className="field w-full px-3 py-2 text-sm outline-none" placeholder={t("Name", "Nama")} value={newCustomer.name} onChange={(event) => setNewCustomer({ ...newCustomer, name: event.target.value })} />
                <input aria-label={t("Phone", "Telepon")} className="field w-full px-3 py-2 text-sm outline-none" inputMode="tel" placeholder={t("Phone / WhatsApp (optional)", "Telepon / WhatsApp (opsional)")} value={newCustomer.phone} onChange={(event) => setNewCustomer({ ...newCustomer, phone: event.target.value })} />
                <div className="flex gap-2">
                  <button className="primary-btn flex-1 py-2 text-sm" type="submit">{t("Add", "Tambah")}</button>
                  <button className="secondary-btn flex-1 py-2 text-sm" onClick={() => setNewCustomer(null)} type="button">{t("Cancel", "Batal")}</button>
                </div>
              </form>
            ) : (
              <div className="mt-2 flex gap-2">
                <select className="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" id="pos-customer" value={customerId} onChange={(event) => setCustomerId(event.target.value)}>
                  <option value="">{t("Walk-in customer", "Pelanggan umum")}</option>
                  {customers.map((row) => <option key={row.id} value={row.id}>{row.name}{row.discountPct > 0 ? ` · ${t("member", "member")} ${row.discountPct}%` : ""}</option>)}
                </select>
                <button aria-label={t("Add a new customer", "Tambah pelanggan baru")} className="secondary-btn px-3 py-2 text-sm" onClick={() => setNewCustomer({ name: "", phone: "" })} type="button">+</button>
              </div>
            )}
            {customer && customer.discountPct > 0 ? <p className="mt-2 text-xs font-semibold text-success">{t(`Member discount ${customer.discountPct}% applied`, `Diskon member ${customer.discountPct}% diterapkan`)}</p> : null}
          </div>

          <div className="min-h-40 flex-1 py-4">
            {cart.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted">{t("Add a product or bundle to begin.", "Tambahkan produk atau paket untuk mulai.")}</p>
            ) : (
              groups.map((group) => group.bundleName ? (
                <div className="border-b border-ink/10 py-3 text-sm" key={group.key}>
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-semibold text-ink">{group.bundleName}</span>
                    <span className="flex items-center gap-2">
                      <span className="font-medium text-ink">{formatMoney(group.lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0))}</span>
                      <button aria-label={t(`Remove ${group.bundleName}`, `Hapus ${group.bundleName}`)} className={stepClass} onClick={() => removeGroup(group.key)} type="button">×</button>
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted">{group.lines.map((line) => `${line.quantity}× ${line.name}`).join(", ")}</p>
                </div>
              ) : group.lines.map((line) => (
                <div className="flex items-center justify-between gap-3 border-b border-ink/10 py-3 text-sm" key={line.key}>
                  <span className="min-w-0">
                    <span className="block truncate text-ink">{line.name}</span>
                    <span className="text-xs text-muted">{formatMoney(line.unitPrice)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <button aria-label={t(`One less ${line.name}`, `Kurangi ${line.name}`)} className={stepClass} onClick={() => changeQuantity(line, -1)} type="button">−</button>
                    <span className="w-5 text-center font-semibold">{line.quantity}</span>
                    <button aria-label={t(`One more ${line.name}`, `Tambah ${line.name}`)} className={stepClass} disabled={(products.find((product) => product.id === line.productId)?.stock ?? 0) <= inCart(line.productId, cart)} onClick={() => changeQuantity(line, 1)} type="button">+</button>
                    <span className="w-20 text-right font-medium text-ink">{formatMoney(line.quantity * line.unitPrice)}</span>
                  </span>
                </div>
              )))
            )}
          </div>

          <div className="border-t border-ink/10 pt-5">
            {totals.discount > 0 ? (
              <div className="mb-2 space-y-1 text-sm text-muted">
                <div className="flex justify-between"><span>{t("Subtotal", "Subtotal")}</span><span>{formatMoney(totals.subtotal)}</span></div>
                <div className="flex justify-between text-success"><span>{t("Member discount", "Diskon member")} ({customer?.discountPct}%)</span><span>−{formatMoney(totals.discount)}</span></div>
              </div>
            ) : null}
            <div className="flex items-center justify-between text-lg font-semibold text-ink">
              <span>Total</span>
              <span>{formatMoney(totals.total)}</span>
            </div>

            <div className="mt-5 grid grid-cols-3 overflow-hidden rounded-xl border border-ink/10 bg-white/40 text-sm" role="group" aria-label={t("Payment method", "Metode pembayaran")}>
              {(["cash", "card", "other"] as const).map((method) => (
                <button aria-pressed={paymentMethod === method} className={`px-2 py-3 transition ${paymentMethod === method ? "bg-ink text-on-dark" : "text-muted hover:text-ink"}`} key={method} onClick={() => setPaymentMethod(method)} type="button">{paymentLabel(method)}</button>
              ))}
            </div>

            <button className="primary-btn mt-5 w-full py-4" disabled={cart.length === 0} onClick={() => void startSale()}>
              {isOnline ? t("Record sale", "Catat penjualan") : t("Queue sale offline", "Simpan penjualan offline")}
            </button>
            {cart.length > 0 ? <button className="mt-2 w-full text-center text-xs font-semibold text-muted hover:text-brand-strong" onClick={() => setCart([])} type="button">{t("Clear sale", "Kosongkan")}</button> : null}

            {saleStatus ? <p aria-live="polite" className="mt-3 text-center text-xs text-muted">{tx(saleStatus)}</p> : null}
          </div>
        </aside>
      </div>
    </main>
  );
}
