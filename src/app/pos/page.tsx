"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { bundleLines, getBundles, regularPrice, type Bundle } from "@/lib/bundles/repository";
import { getCachedCatalog, refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { createCustomer, DEFAULT_LOYALTY, getCustomers, getLoyaltySettings, maxRedeemable, pointsEarned, type Customer, type LoyaltySettings } from "@/lib/customers/repository";
import { offlineDatabase } from "@/lib/offline/database";
import { getPartners, type Partner } from "@/lib/partners/repository";
import { getDeviceLocationId, getLocations, getLocationStock, MAIN_SHOP, setDeviceLocationId, stockAt, usableDeviceLocation, type Location, type LocationStockRow } from "@/lib/locations/repository";
import { getPriceLevels, levelPrice, type PriceLevel } from "@/lib/price-lists/repository";
import { bestPromo, buyGetOffer, DEFAULT_STAMPS, freeUnits, fullCards, getPromos, getStampSettings, promoPrice, splitFree, stampsEarned, type ProductPromo, type StampSettings } from "@/lib/promos/repository";
import { customerPriceLevelId, getTiers, memberDiscountPct, tierOf, type CustomerTier } from "@/lib/tiers/repository";
import { localDateKey } from "@/lib/reports/summary";
import { cartTotals, PAYMENT_METHODS, recordSale, toSalePayload, type CartLine, type HeldSale, type PaymentMethod } from "@/lib/sales/repository";
import { DEFAULT_SETTINGS, findVoucher, getStoreSettings, getVouchers, shopClock, voucherProblem, type StoreSettings, type Voucher, type VoucherProblem } from "@/lib/settings/repository";
import { getOpenShift, type Shift } from "@/lib/shifts/repository";
import { isAuthDisabled } from "@/lib/env";
import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";

/** Why a voucher code cannot be used, in both languages. */
const voucherProblemText: Record<VoucherProblem, Text> = {
  unknown: text("No voucher with that code.", "Kode voucher tidak ditemukan."),
  inactive: text("That voucher is switched off.", "Voucher itu sedang nonaktif."),
  expired: text("That voucher has expired.", "Voucher itu sudah kedaluwarsa."),
  min_order: text("The order is below the voucher's minimum.", "Belanja belum mencapai minimal voucher."),
};

const stepClass = "flex h-7 w-7 items-center justify-center rounded-lg border border-ink/10 bg-white/60 text-sm font-semibold text-ink hover:bg-white disabled:opacity-40";

export default function PointOfSale() {
  const router = useRouter();
  const { currency, formatMoney, formatDate, paymentLabel, parseInput, t, tx } = useLocale();
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  // Branches, their stock, and the shop this device's till sells at ("" is the main shop).
  const [locations, setLocations] = useState<Location[]>([]);
  const [stockRows, setStockRows] = useState<LocationStockRow[]>([]);
  const [locationId, setLocationId] = useState(MAIN_SHOP);
  // The catalog with each product's stock at this till's shop, not the total.
  const products = useMemo(() => catalog.map((product) => ({ ...product, stock: stockAt(product.id, product.stock, locationId, stockRows) })), [catalog, locationId, stockRows]);
  const [bundles, setBundles] = useState<Bundle[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [tiers, setTiers] = useState<CustomerTier[]>([]);
  const [priceLevels, setPriceLevels] = useState<PriceLevel[]>([]);
  // The price list the cart is priced at, "" for normal prices. It follows the customer's tier.
  const [priceLevelId, setPriceLevelId] = useState("");
  const [newCustomer, setNewCustomer] = useState<{ name: string; phone: string } | null>(null);
  const [loyalty, setLoyalty] = useState<LoyaltySettings>(DEFAULT_LOYALTY);
  const [pointsInput, setPointsInput] = useState("");
  const [promos, setPromos] = useState<ProductPromo[]>([]);
  const [stampRules, setStampRules] = useState<StampSettings>(DEFAULT_STAMPS);
  // Whether the cashier is using one of the customer's full stamp cards on this sale.
  const [useCard, setUseCard] = useState(false);
  // Partners who bring sales and earn a commission. "" means the sale has no partner.
  const [partners, setPartners] = useState<Partner[]>([]);
  const [partnerId, setPartnerId] = useState("");
  // The last sale recorded online, so its receipt can be opened, printed or shared.
  const [lastSaleId, setLastSaleId] = useState<string | null>(null);
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  // Now, for promo hours. Moves on every 30 seconds, so a happy hour starts and ends on time.
  const [clockTick, setClockTick] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setClockTick(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [voucherInput, setVoucherInput] = useState("");
  // The code the cashier applied. Checked on every change to the cart, so a voucher can stop applying.
  const [appliedCode, setAppliedCode] = useState("");
  const [note, setNote] = useState("");
  const [payLater, setPayLater] = useState(false);
  const [dueOn, setDueOn] = useState("");
  const [cashReceived, setCashReceived] = useState("");
  const [openShift, setOpenShift] = useState<Shift | null>(null);
  const [held, setHeld] = useState<HeldSale[]>([]);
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
      setCatalog(cachedCatalog);
      setCatalogStatus("cached");

      if (window.navigator.onLine) {
        try {
          const liveCatalog = await refreshCatalog();
          setCatalog(liveCatalog);
          setCatalogStatus("ready");
        } catch {
          // Cached catalog remains available when the network or Supabase is unavailable.
        }
      }
    };
    // Bundles and customers are extras: if they cannot load (offline), the till still sells products.
    const loadExtras = async () => {
      const [bundleRows, customerRows, loyaltyRow, settingsRow, voucherRows, shiftRow, heldRows, tierRows, levelRows, promoRows, stampRow, partnerRows, locationRows, locationStock] = await Promise.allSettled([getBundles(), getCustomers(), getLoyaltySettings(), getStoreSettings(), getVouchers(), getOpenShift(getDeviceLocationId()), offlineDatabase.heldSales.orderBy("createdAt").toArray(), getTiers(), getPriceLevels(), getPromos(), getStampSettings(), getPartners(), getLocations(), getLocationStock()]);
      if (bundleRows.status === "fulfilled") setBundles(bundleRows.value.filter((bundle) => bundle.active));
      if (customerRows.status === "fulfilled") setCustomers(customerRows.value);
      if (loyaltyRow.status === "fulfilled") setLoyalty(loyaltyRow.value);
      if (settingsRow.status === "fulfilled") setSettings(settingsRow.value);
      if (voucherRows.status === "fulfilled") setVouchers(voucherRows.value);
      if (shiftRow.status === "fulfilled") setOpenShift(shiftRow.value);
      if (heldRows.status === "fulfilled") setHeld(heldRows.value);
      if (tierRows.status === "fulfilled") setTiers(tierRows.value);
      if (levelRows.status === "fulfilled") setPriceLevels(levelRows.value);
      if (promoRows.status === "fulfilled") setPromos(promoRows.value);
      if (stampRow.status === "fulfilled") setStampRules(stampRow.value);
      if (partnerRows.status === "fulfilled") setPartners(partnerRows.value.filter((partner) => partner.active));
      if (locationRows.status === "fulfilled") {
        setLocations(locationRows.value);
        setLocationId(usableDeviceLocation(locationRows.value));
      }
      if (locationStock.status === "fulfilled") setStockRows(locationStock.value);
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
  // Shops that can have a till here: switched-on branches. Warehouses do not sell.
  const branches = locations.filter((location) => location.kind === "branch" && location.active);
  // The bigger of the customer's own discount and their tier's.
  const memberPct = memberDiscountPct(customer, tiers);
  const memberTier = tierOf(customer, tiers);
  const priceLevel = priceLevels.find((level) => level.id === priceLevelId) ?? null;
  // Promo days and hours follow the shop's clock (its time zone is in Settings).
  const promoClock = shopClock(settings.timeZone, clockTick);
  /** How an offer is named: its own name, or "Buy 2 get 1". */
  const offerLabel = (promo: ProductPromo) => promo.name || t(`Buy ${promo.buyQty} get ${promo.getQty}`, `Beli ${promo.buyQty} gratis ${promo.getQty}`);
  // "Buy X get Y" offers: the free items are split off as lines at price 0, and those lines are
  // what the totals and the sale use. Bundles never count towards an offer.
  const free = freeUnits(cart.filter((line) => !line.bundleKey).map((line) => {
    const product = products.find((row) => row.id === line.productId);
    return { key: line.key, productId: line.productId, categoryId: product?.categoryId ?? null, unitPrice: line.unitPrice, normalPrice: product?.price ?? -1, quantity: line.quantity };
  }), promos, promoClock);
  const pricedCart = splitFree(cart, free, offerLabel);
  const subtotal = pricedCart.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
  const appliedVoucher = appliedCode ? findVoucher(vouchers, appliedCode) : undefined;
  const voucherIssue = appliedCode ? voucherProblem(appliedVoucher, subtotal, localDateKey(new Date())) : null;
  const activeVoucher = appliedCode && !voucherIssue ? appliedVoucher : undefined;
  // Stamp card: one full card can be used on a sale. It comes off after the voucher, before points.
  const cardsHeld = customer ? fullCards(customer.stamps, stampRules) : 0;
  // Stamps shown on the card: a balance that is an exact number of cards shows a full card, not an empty one.
  const cardProgress = customer && customer.stamps > 0 ? customer.stamps % stampRules.stampsNeeded || stampRules.stampsNeeded : 0;
  const cardsToUse = useCard && cardsHeld > 0 ? 1 : 0;
  const checkout = { discountPct: memberPct, voucher: activeVoucher ? { kind: activeVoucher.kind, value: activeVoucher.value } : null, stampValue: cardsToUse * stampRules.reward, taxPct: settings.taxPct, roundingStep: settings.roundingStep };
  const beforePoints = cartTotals(pricedCart, checkout);
  // Points the cashier asked to use, limited to the balance and to what is left before tax.
  const maxPoints = customer ? maxRedeemable(beforePoints.subtotal - beforePoints.discount, customer.points, loyalty) : 0;
  const pointsToUse = Math.min(maxPoints, Math.max(0, Math.floor(Number(pointsInput) || 0)));
  const totals = cartTotals(pricedCart, { ...checkout, pointsValue: pointsToUse * loyalty.pointValue });
  // Points are earned on what was spent, not on the tax.
  const willEarn = customer ? pointsEarned(totals.total - totals.tax, loyalty) : 0;
  const units = cart.reduce((sum, line) => sum + line.quantity, 0);
  const willStamp = customer ? stampsEarned(units, totals.total - totals.tax, stampRules) : 0;
  const earnParts = [willEarn > 0 ? t(`${willEarn} ${willEarn === 1 ? "point" : "points"}`, `${willEarn} poin`) : null, willStamp > 0 ? t(`${willStamp} ${willStamp === 1 ? "stamp" : "stamps"}`, `${willStamp} stempel`) : null].filter(Boolean);
  // Change to give back for cash, when the cashier typed what the customer handed over.
  const change = paymentMethod === "cash" && !payLater && cashReceived ? parseInput(cashReceived) - totals.total : null;

  /**
   * A product's price at the till: its price-list price, or the best running promo on its normal
   * price when that is lower. A promo and a price list do not add up.
   */
  const tillPrice = (product: CatalogProduct, level: PriceLevel | null) => {
    const listed = levelPrice(product, level);
    const promo = bestPromo(promos, product, promoClock);
    const onPromo = promo ? promoPrice(product.price, promo) : listed;
    return onPromo < listed && promo ? { price: onPromo, promo } : { price: listed, promo: null };
  };
  const promoLabel = (promo: ProductPromo) => promo.kind === "buy_get" ? offerLabel(promo) : promo.name || (promo.kind === "percent" ? `−${promo.value}%` : t("Promo", "Promo"));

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
      const till = tillPrice(product, priceLevel);
      return [...current, { key: crypto.randomUUID(), productId: product.id, name: product.name, quantity: 1, unitPrice: till.price, promoName: till.promo ? promoLabel(till.promo) : undefined }];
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

  /** Prices the cart at a price list ("" for normal prices) and running promos. Bundles keep their bundle price. */
  function applyPriceLevel(levelId: string) {
    const level = priceLevels.find((row) => row.id === levelId) ?? null;
    setPriceLevelId(levelId);
    setCart((current) => current.map((line) => {
      if (line.bundleKey) return line;
      const product = products.find((row) => row.id === line.productId);
      if (!product) return line;
      const till = tillPrice(product, level);
      return { ...line, unitPrice: till.price, promoName: till.promo ? promoLabel(till.promo) : undefined };
    }));
  }

  /** Sets the shop this device sells at: its stock and its shift. Kept on this device. */
  function chooseLocation(id: string) {
    setLocationId(id);
    setDeviceLocationId(id);
    setOpenShift(null);
    void getOpenShift(id).then(setOpenShift).catch(() => undefined);
  }

  /** Picks the customer, and the price list of their tier. */
  function chooseCustomer(id: string, list: Customer[] = customers) {
    setCustomerId(id);
    setPointsInput("");
    setUseCard(false);
    applyPriceLevel(customerPriceLevelId(list.find((row) => row.id === id), tiers) ?? "");
  }

  async function addCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newCustomer) return;
    try {
      const created = await createCustomer({ name: newCustomer.name, phone: newCustomer.phone, notes: "", discountPct: 0 });
      setCustomers((current) => [...current, created].sort((left, right) => left.name.localeCompare(right.name)));
      chooseCustomer(created.id, [...customers, created]);
      setNewCustomer(null);
    } catch (error) {
      setSaleStatus(error instanceof Error ? text(error.message) : text("Could not add the customer.", "Gagal menambah pelanggan."));
    }
  }

  async function startSale() {
    if (cart.length === 0) return;

    if (payLater && !customer) {
      setSaleStatus(text("Choose a customer to let them pay later.", "Pilih pelanggan agar bisa bayar nanti."));
      return;
    }
    if (change !== null && change < 0) {
      setSaleStatus(text("The cash received is less than the total.", "Uang diterima kurang dari total."));
      return;
    }

    setLastSaleId(null);
    const payload = toSalePayload(crypto.randomUUID(), pricedCart, paymentMethod, {
      customer: customer ? { id: customer.id, discountPct: memberPct } : null,
      points: { redeemed: pointsToUse, pointValue: loyalty.pointValue },
      stamps: { cards: cardsToUse, reward: stampRules.reward },
      voucher: activeVoucher ? { code: activeVoucher.code, kind: activeVoucher.kind, value: activeVoucher.value } : null,
      taxPct: settings.taxPct,
      roundingStep: settings.roundingStep,
      note,
      paid: !payLater,
      dueOn: dueOn || null,
      partnerId: partnerId || null,
      locationId: locationId || null,
    });
    setSaleStatus(isOnline ? text("Recording sale...", "Mencatat penjualan...") : text("Saving sale offline...", "Menyimpan penjualan offline..."));

    try {
      if (!isOnline) throw new Error("offline");
      try {
        await recordSale(payload);
      } catch (error) {
        // A sale the store refused (stock ran out, voucher expired...) would fail again on every
        // retry, so say why and keep the cart. Only a lost connection is queued for later.
        const lostConnection = !isAuthDisabled() && (error instanceof TypeError || !window.navigator.onLine);
        if (!lostConnection) {
          setSaleStatus(error instanceof Error ? text(error.message) : text("The sale could not be recorded.", "Penjualan gagal dicatat."));
          return;
        }
        throw error;
      }
      setSaleStatus(text("Sale recorded", "Penjualan tercatat"));
      setLastSaleId(payload.saleId);
      // Points and stamp balances changed; refresh them for the next sale.
      void getCustomers().then(setCustomers).catch(() => undefined);
      // Show the new stock levels straight away; if this fails the sale is still recorded.
      void refreshCatalog().then(setCatalog).catch(() => undefined);
      void getLocationStock().then(setStockRows).catch(() => undefined);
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
    setPriceLevelId("");
    setPartnerId("");
    setPointsInput("");
    setUseCard(false);
    setVoucherInput("");
    setAppliedCode("");
    setNote("");
    setPayLater(false);
    setDueOn("");
    setCashReceived("");
  }

  /** Puts the current sale aside (on this device) so the till is free for the next customer. */
  async function holdSale() {
    if (cart.length === 0) return;
    const sale: HeldSale = { id: crypto.randomUUID(), label: customer?.name ?? t(`Sale ${held.length + 1}`, `Penjualan ${held.length + 1}`), createdAt: new Date().toISOString(), cart, customerId, priceLevelId, partnerId };
    await offlineDatabase.heldSales.put(sale);
    setHeld((current) => [...current, sale]);
    setCart([]);
    setCustomerId("");
    setPriceLevelId("");
    setPartnerId("");
    setPointsInput("");
    setUseCard(false);
    setSaleStatus(text(`Sale put aside as ${sale.label}`, `Penjualan disimpan sebagai ${sale.label}`));
  }

  async function resumeHeld(sale: HeldSale) {
    if (cart.length > 0) return;
    await offlineDatabase.heldSales.delete(sale.id);
    setHeld((current) => current.filter((row) => row.id !== sale.id));
    setCart(sale.cart);
    setCustomerId(sale.customerId);
    setPriceLevelId(sale.priceLevelId ?? "");
    // A partner switched off since the sale was put aside is left out.
    setPartnerId(sale.partnerId && partners.some((partner) => partner.id === sale.partnerId) ? sale.partnerId : "");
    setSaleStatus(null);
  }

  async function discardHeld(sale: HeldSale) {
    await offlineDatabase.heldSales.delete(sale.id);
    setHeld((current) => current.filter((row) => row.id !== sale.id));
  }

  function applyVoucher(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAppliedCode(voucherInput.trim().toUpperCase());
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
              {branches.length > 0 ? (
                <label className="flex items-center gap-2 text-sm text-muted">
                  {t("Selling at", "Berjualan di")}
                  <select className="field px-2 py-1 text-sm font-semibold text-ink outline-none" value={locationId || "main"} onChange={(event) => chooseLocation(event.target.value === "main" ? MAIN_SHOP : event.target.value)}>
                    <option value="main">{t("Main shop", "Toko utama")}</option>
                    {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </select>
                </label>
              ) : <p className="text-sm text-muted">{t("Main shop", "Toko utama")}</p>}
              <h2 className="mt-1 text-3xl font-semibold tracking-tight text-ink">{t("Choose a product", "Pilih produk")}</h2>
            </div>
            <span className="rounded-full bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-strong">{products.length} {t("available", "tersedia")}</span>
          </div>

          <div className="mb-4 text-xs font-medium uppercase tracking-[0.16em] text-muted">
            {catalogStatus === "loading" ? t("Loading catalog...", "Memuat katalog...") : catalogStatus === "cached" ? t("Using cached catalog", "Memakai katalog tersimpan") : t("Catalog synced", "Katalog tersinkron")}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {products.map((product) => {
              const till = tillPrice(product, priceLevel);
              // An offer counts items at their normal price, so it shows only when nothing else is cheaper.
              const offer = till.price === product.price ? buyGetOffer(promos, product, promoClock) : null;
              const badge = till.promo ?? offer;
              return (
              <button className="group inset-panel p-4 text-left transition duration-200 hover:-translate-y-0.5 hover:border-brand hover:shadow-[0_10px_24px_rgba(199,92,59,0.08)] disabled:cursor-not-allowed disabled:opacity-40" disabled={stockLeft(product) <= 0} key={product.id} onClick={() => addToCart(product)}>
                <div className="flex aspect-[4/3] items-end rounded-xl bg-[#efe4d8] p-4 text-4xl font-semibold text-brand transition group-hover:bg-[#f3d7c8]">{product.name.slice(0, 1)}</div>
                <p className="mt-4 flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-subtle"><span className="truncate">{product.category === "Uncategorized" ? t("Uncategorized", "Tanpa kategori") : product.category}</span>{badge ? <span className="shrink-0 rounded-full bg-success-soft px-2 py-0.5 tracking-[0.08em] text-success">{promoLabel(badge)}{badge.endsAt ? ` · ${t(`until ${badge.endsAt}`, `s.d. ${badge.endsAt}`)}` : ""}</span> : null}</p>
                <div className="mt-2 flex items-center justify-between gap-4">
                  <span className="font-semibold text-ink">{product.name}</span>
                  <span className="text-right text-sm font-medium text-ink">{formatMoney(till.price)}{till.price !== product.price ? <span className="block text-xs font-normal text-muted line-through">{formatMoney(product.price)}</span> : null}</span>
                </div>
                <p className="mt-2 text-xs text-muted">{product.stock === 0 ? t("Out of stock", "Stok habis") : t(`${product.stock} in stock`, `Stok ${product.stock}`)} · {product.sku}</p>
              </button>
              );
            })}
          </div>
        </section>

        <aside className="surface flex h-fit flex-col p-5 sm:p-6 xl:sticky xl:top-24">
          <div className={`mb-4 rounded-xl px-3 py-2 text-xs ${openShift ? "bg-success-soft text-success" : "bg-brand-soft text-brand-strong"}`}>
            {openShift ? t(`Shift open since ${formatDate(openShift.openedAt, { timeStyle: "short" })}`, `Shift dibuka sejak ${formatDate(openShift.openedAt, { timeStyle: "short" })}`) : t("No shift open. Sales still work, but are not in a cash recap.", "Belum ada shift. Penjualan tetap bisa, tapi tidak masuk rekap kas.")}
            {" · "}<Link className="font-semibold underline-offset-2 hover:underline" href="/shifts">{openShift ? t("Cash & close", "Kas & tutup") : t("Open shift", "Buka shift")}</Link>
          </div>

          {held.length > 0 ? (
            <div className="mb-4 rounded-xl bg-white/50 p-3">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-muted">{t("Put aside", "Disimpan")}</p>
              <ul className="mt-2 space-y-1">
                {held.map((sale) => (
                  <li className="flex items-center justify-between gap-2 text-sm" key={sale.id}>
                    <span className="min-w-0 truncate">{sale.label} <span className="text-xs text-muted">· {sale.cart.reduce((sum, line) => sum + line.quantity, 0)} {t("items", "item")}</span></span>
                    <span className="flex shrink-0 gap-1">
                      <button className="rounded-lg px-2 py-1 text-xs font-semibold text-ink hover:bg-white disabled:opacity-40" disabled={cart.length > 0} onClick={() => void resumeHeld(sale)} title={cart.length > 0 ? t("Finish or put aside the current sale first", "Selesaikan atau simpan penjualan saat ini dulu") : undefined} type="button">{t("Resume", "Lanjutkan")}</button>
                      <button aria-label={t(`Discard ${sale.label}`, `Buang ${sale.label}`)} className="rounded-lg px-2 py-1 text-xs font-semibold text-brand-strong hover:bg-danger-soft" onClick={() => void discardHeld(sale)} type="button">×</button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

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
                <select className="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" id="pos-customer" value={customerId} onChange={(event) => chooseCustomer(event.target.value)}>
                  <option value="">{t("Walk-in customer", "Pelanggan umum")}</option>
                  {customers.map((row) => {
                    const pct = memberDiscountPct(row, tiers);
                    const tier = tierOf(row, tiers);
                    return <option key={row.id} value={row.id}>{row.name}{tier ? ` · ${tier.name}` : pct > 0 ? ` · ${t("member", "member")}` : ""}{pct > 0 ? ` ${pct}%` : ""}</option>;
                  })}
                </select>
                <button aria-label={t("Add a new customer", "Tambah pelanggan baru")} className="secondary-btn px-3 py-2 text-sm" onClick={() => setNewCustomer({ name: "", phone: "" })} type="button">+</button>
              </div>
            )}
            {customer && (memberPct > 0 || memberTier) ? <p className="mt-2 text-xs font-semibold text-success">{memberTier ? t(`${memberTier.name} tier`, `Tier ${memberTier.name}`) : null}{memberTier && memberPct > 0 ? " · " : null}{memberPct > 0 ? (memberTier ? t(`member discount ${memberPct}%`, `diskon member ${memberPct}%`) : t(`Member discount ${memberPct}% applied`, `Diskon member ${memberPct}% diterapkan`)) : null}</p> : null}
            {priceLevels.length > 0 ? (
              <label className="mt-3 flex items-center gap-2 text-xs font-semibold text-muted">
                {t("Prices", "Harga")}
                <select className="field min-w-0 flex-1 px-2 py-1.5 text-sm font-normal text-ink outline-none" value={priceLevelId} onChange={(event) => applyPriceLevel(event.target.value)}>
                  <option value="">{t("Normal prices", "Harga normal")}</option>
                  {priceLevels.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}
                </select>
              </label>
            ) : null}
            {partners.length > 0 ? (
              <label className="mt-3 flex items-center gap-2 text-xs font-semibold text-muted">
                {t("Partner", "Rekanan")}
                <select className="field min-w-0 flex-1 px-2 py-1.5 text-sm font-normal text-ink outline-none" value={partnerId} onChange={(event) => setPartnerId(event.target.value)}>
                  <option value="">{t("No partner", "Tanpa rekanan")}</option>
                  {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
                </select>
              </label>
            ) : null}
            {customer && loyalty.enabled ? (
              <div className="mt-3 rounded-xl bg-white/50 p-3 text-xs">
                <p className="text-muted">{t(`${customer.points} points, worth ${formatMoney(customer.points * loyalty.pointValue)}`, `${customer.points} poin, senilai ${formatMoney(customer.points * loyalty.pointValue)}`)}</p>
                {maxPoints > 0 ? (
                  <div className="mt-2 flex items-center gap-2">
                    <label className="sr-only" htmlFor="pos-points">{t("Points to use", "Poin yang dipakai")}</label>
                    <input className="field w-24 px-2 py-1.5 text-sm outline-none" id="pos-points" max={maxPoints} min="0" placeholder="0" step="1" type="number" value={pointsInput} onChange={(event) => setPointsInput(event.target.value)} />
                    <button className="secondary-btn px-3 py-1.5 text-xs" onClick={() => setPointsInput(String(maxPoints))} type="button">{t(`Use ${maxPoints}`, `Pakai ${maxPoints}`)}</button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {customer && stampRules.enabled ? (
              <div className="mt-3 rounded-xl bg-white/50 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-muted">{t("Stamp card", "Kartu stempel")}: <span className="font-semibold text-ink">{cardProgress}/{stampRules.stampsNeeded}</span>{cardsHeld > 0 ? <span className="font-semibold text-success"> · {t(`${cardsHeld} full ${cardsHeld === 1 ? "card" : "cards"}`, `${cardsHeld} kartu penuh`)}</span> : null}</p>
                </div>
                {stampRules.stampsNeeded <= 20 ? (
                  <div aria-hidden="true" className="mt-2 flex flex-wrap gap-1">
                    {Array.from({ length: stampRules.stampsNeeded }, (_, index) => <span className={`h-3 w-3 rounded-full border ${index < cardProgress ? "border-brand bg-brand" : "border-ink/30 bg-white"}`} key={index} />)}
                  </div>
                ) : null}
                {cardsHeld > 0 ? (
                  <label className="mt-2 flex items-center gap-2 font-semibold text-ink">
                    <input checked={useCard} type="checkbox" onChange={(event) => setUseCard(event.target.checked)} />
                    {t(`Use a full card (−${formatMoney(stampRules.reward)})`, `Pakai kartu penuh (−${formatMoney(stampRules.reward)})`)}
                  </label>
                ) : null}
              </div>
            ) : null}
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
              ) : group.lines.map((line) => {
                const given = free.get(line.key);
                return (
                <div className="flex items-center justify-between gap-3 border-b border-ink/10 py-3 text-sm" key={line.key}>
                  <span className="min-w-0">
                    <span className="block truncate text-ink">{line.name}</span>
                    <span className="text-xs text-muted">{formatMoney(line.unitPrice)}{line.promoName ? <span className="ml-1 font-semibold text-success">· {line.promoName}</span> : null}</span>
                    {given ? <span className="block text-xs font-semibold text-success">{t(`${given.free} free`, `${given.free} gratis`)} · {offerLabel(given.promo)}</span> : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <button aria-label={t(`One less ${line.name}`, `Kurangi ${line.name}`)} className={stepClass} onClick={() => changeQuantity(line, -1)} type="button">−</button>
                    <span className="w-5 text-center font-semibold">{line.quantity}</span>
                    <button aria-label={t(`One more ${line.name}`, `Tambah ${line.name}`)} className={stepClass} disabled={(products.find((product) => product.id === line.productId)?.stock ?? 0) <= inCart(line.productId, cart)} onClick={() => changeQuantity(line, 1)} type="button">+</button>
                    <span className="w-20 text-right font-medium text-ink">{formatMoney((line.quantity - (given?.free ?? 0)) * line.unitPrice)}</span>
                  </span>
                </div>
                );
              }))
            )}
          </div>

          <div className="border-t border-ink/10 pt-5">
            <form className="flex gap-2" onSubmit={applyVoucher}>
              <label className="sr-only" htmlFor="pos-voucher">{t("Voucher code", "Kode voucher")}</label>
              <input className="field min-w-0 flex-1 px-3 py-2 text-sm uppercase outline-none" id="pos-voucher" placeholder={t("Voucher code", "Kode voucher")} value={voucherInput} onChange={(event) => setVoucherInput(event.target.value)} />
              {appliedCode ? <button className="secondary-btn px-3 py-2 text-xs" onClick={() => { setAppliedCode(""); setVoucherInput(""); }} type="button">{t("Remove", "Hapus")}</button> : <button className="secondary-btn px-3 py-2 text-xs" disabled={!voucherInput.trim()} type="submit">{t("Apply", "Pakai")}</button>}
            </form>
            {appliedCode ? <p className={`mt-1 text-xs ${voucherIssue ? "text-brand-strong" : "text-success"}`}>{voucherIssue ? tx(voucherProblemText[voucherIssue]) : `${appliedCode}${activeVoucher?.name ? ` · ${activeVoucher.name}` : ""}`}</p> : null}

            <label className="mt-3 block">
              <span className="sr-only">{t("Note", "Catatan")}</span>
              <input className="field w-full px-3 py-2 text-sm outline-none" placeholder={t("Note for this sale (optional)", "Catatan penjualan (opsional)")} value={note} onChange={(event) => setNote(event.target.value)} />
            </label>

            <div className="mb-2 mt-4 space-y-1 text-sm text-muted">
              {totals.discount > 0 || totals.tax > 0 || totals.rounding !== 0 ? <div className="flex justify-between"><span>{t("Subtotal", "Subtotal")}</span><span>{formatMoney(totals.subtotal)}</span></div> : null}
              {totals.memberDiscount > 0 ? <div className="flex justify-between text-success"><span>{memberTier ? memberTier.name : t("Member discount", "Diskon member")} ({memberPct}%)</span><span>−{formatMoney(totals.memberDiscount)}</span></div> : null}
              {totals.voucherDiscount > 0 ? <div className="flex justify-between text-success"><span>{t("Voucher", "Voucher")} {activeVoucher?.code}</span><span>−{formatMoney(totals.voucherDiscount)}</span></div> : null}
              {totals.stampDiscount > 0 ? <div className="flex justify-between text-success"><span>{t("Stamp card", "Kartu stempel")}</span><span>−{formatMoney(totals.stampDiscount)}</span></div> : null}
              {totals.pointsDiscount > 0 ? <div className="flex justify-between text-success"><span>{t(`Points (${pointsToUse})`, `Poin (${pointsToUse})`)}</span><span>−{formatMoney(totals.pointsDiscount)}</span></div> : null}
              {totals.tax > 0 ? <div className="flex justify-between"><span>{t(`Tax (${settings.taxPct}%)`, `Pajak (${settings.taxPct}%)`)}</span><span>{formatMoney(totals.tax)}</span></div> : null}
              {totals.rounding !== 0 ? <div className="flex justify-between"><span>{t("Rounding", "Pembulatan")}</span><span>{totals.rounding > 0 ? "" : "−"}{formatMoney(Math.abs(totals.rounding))}</span></div> : null}
            </div>
            <div className="flex items-center justify-between text-lg font-semibold text-ink">
              <span>Total</span>
              <span>{formatMoney(totals.total)}</span>
            </div>
            {earnParts.length > 0 && cart.length > 0 ? <p className="mt-1 text-right text-xs text-muted">{t(`Earns ${earnParts.join(" and ")}`, `Dapat ${earnParts.join(" dan ")}`)}</p> : null}

            <div className="mt-5 grid grid-cols-5 overflow-hidden rounded-xl border border-ink/10 bg-white/40 text-xs" role="group" aria-label={t("Payment method", "Metode pembayaran")}>
              {PAYMENT_METHODS.map((method) => (
                <button aria-pressed={paymentMethod === method} className={`px-1 py-3 font-semibold transition ${paymentMethod === method ? "bg-ink text-on-dark" : "text-muted hover:text-ink"}`} key={method} onClick={() => setPaymentMethod(method)} type="button">{paymentLabel(method)}</button>
              ))}
            </div>

            {paymentMethod === "cash" && !payLater && cart.length > 0 ? (
              <div className="mt-3 flex items-center gap-2 text-sm">
                <label className="shrink-0 text-muted" htmlFor="pos-cash">{t("Cash received", "Uang diterima")} ({currency})</label>
                <input className="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" id="pos-cash" min="0" step="any" type="number" value={cashReceived} onChange={(event) => setCashReceived(event.target.value)} />
              </div>
            ) : null}
            {change !== null ? <p className={`mt-1 text-right text-sm font-semibold ${change < 0 ? "text-brand-strong" : "text-success"}`}>{change < 0 ? t(`Short by ${formatMoney(-change)}`, `Kurang ${formatMoney(-change)}`) : t(`Change ${formatMoney(change)}`, `Kembalian ${formatMoney(change)}`)}</p> : null}

            <label className={`mt-3 flex items-center gap-2 text-sm ${customer ? "text-ink" : "text-subtle"}`}>
              <input checked={payLater} disabled={!customer} type="checkbox" onChange={(event) => setPayLater(event.target.checked)} />
              {t("Pay later (customer owes the total)", "Bayar nanti (pelanggan berutang)")}
            </label>
            {!customer ? <p className="mt-1 text-xs text-subtle">{t("Choose a customer to let them pay later.", "Pilih pelanggan agar bisa bayar nanti.")}</p> : null}
            {payLater ? (
              <label className="mt-2 flex items-center gap-2 text-sm">
                <span className="shrink-0 text-muted">{t("Due on", "Jatuh tempo")}</span>
                <input className="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" type="date" value={dueOn} onChange={(event) => setDueOn(event.target.value)} />
              </label>
            ) : null}

            <button className="primary-btn mt-5 w-full py-4" disabled={cart.length === 0} onClick={() => void startSale()}>
              {payLater ? t("Record sale, pay later", "Catat, bayar nanti") : isOnline ? t("Record sale", "Catat penjualan") : t("Queue sale offline", "Simpan penjualan offline")}
            </button>
            {cart.length > 0 ? (
              <div className="mt-2 flex justify-center gap-4 text-xs font-semibold">
                <button className="text-ink hover:text-brand-strong" onClick={() => void holdSale()} type="button">{t("Put aside", "Simpan dulu")}</button>
                <button className="text-muted hover:text-brand-strong" onClick={() => setCart([])} type="button">{t("Clear sale", "Kosongkan")}</button>
              </div>
            ) : null}

            {saleStatus ? <p aria-live="polite" className="mt-3 text-center text-xs text-muted">{tx(saleStatus)}{lastSaleId ? <> · <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href={`/sales/${lastSaleId}`}>{t("Open receipt", "Buka struk")}</Link></> : null}</p> : null}
          </div>
        </aside>
      </div>
    </main>
  );
}
