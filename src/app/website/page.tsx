"use client";

// Owners link the shop's own website (the Vinoux store) here. The website's server calls the
// database's website_call() with a website key made on this page: it checks stock before taking
// a payment, hands over each paid order (it lands on Orders and is recorded as a sale), and asks
// how its orders are going. See src/lib/website/keys.ts and
// supabase/migrations/20261206000100_website_link.sql.

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

import { AppNav } from "@/components/top-nav";
import { getPublicEnv, isAuthDisabled } from "@/lib/env";
import { text, useLocale, type Text } from "@/lib/locale";
import { getCurrentUserRole } from "@/lib/supabase/auth";
import { MAX_ACTIVE_WEBSITE_KEYS, WEBSITE_KEY_NAME_MAX, createWebsiteKey, getWebsiteKeys, revokeWebsiteKey, type WebsiteKey } from "@/lib/website/keys";

const PLACEHOLDER_KEY = "bzw_YOUR_KEY";

const STEPS: Text[] = [
  text(
    "Before taking a payment, the website asks how many of each product the main shop has, so it never sells a bottle that isn't on the shelf.",
    "Sebelum menerima pembayaran, situs web menanyakan stok setiap produk di toko utama, agar tidak menjual botol yang tidak ada di rak.",
  ),
  text(
    "Once the customer has paid, the order arrives on Orders (WEB-0001, ...) and is recorded as a sale at once: at the prices and discount the customer paid, paid the way they paid, to the customer found or added by phone.",
    "Setelah pelanggan membayar, pesanan masuk ke Pesanan (WEB-0001, ...) dan langsung dicatat sebagai penjualan: dengan harga dan diskon yang dibayar pelanggan, metode bayar yang dipakai, untuk pelanggan yang ditemukan atau ditambahkan lewat nomor telepon.",
  ),
  text(
    "Website prices include PPN. If the shop charges tax, Biznizer works it out of the price, so the sale still comes to what the customer paid.",
    "Harga di situs web sudah termasuk PPN. Jika toko memungut pajak, Biznizer menghitungnya dari harga, sehingga penjualan tetap sama dengan yang dibayar pelanggan.",
  ),
  text(
    "If an order can't be recorded (not enough stock at the main shop, or a SKU the catalog doesn't have), it waits on Orders with the reason. Fix it, then press Confirm.",
    "Jika pesanan tidak bisa dicatat (stok toko utama kurang, atau SKU tidak ada di katalog), pesanan menunggu di Pesanan beserta alasannya. Perbaiki, lalu tekan Konfirmasi.",
  ),
  text(
    "When you mark an order delivered or turn it down, the customer sees it on the website's order page.",
    "Saat Anda menandai pesanan terkirim atau menolaknya, pelanggan melihatnya di halaman pesanan situs web.",
  ),
];

/** The Supabase address and publishable key the website needs. Both are public: browsers get them too. */
function supabaseSettings() {
  try {
    const env = getPublicEnv();
    return { url: env.NEXT_PUBLIC_SUPABASE_URL, key: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };
  } catch {
    return { url: "https://your-project.supabase.co", key: "your-publishable-key" };
  }
}

export default function WebsitePage() {
  const { formatDate, t, tx } = useLocale();
  const demoMode = isAuthDisabled();
  const [isOwner, setIsOwner] = useState<boolean | null>(null);
  const [keys, setKeys] = useState<WebsiteKey[]>([]);
  const [name, setName] = useState("");
  const [status, setStatus] = useState<Text | null>(null);
  const [busy, setBusy] = useState(false);
  // The key just made. Shown until the owner says it is saved; after that nobody can see it again.
  const [fresh, setFresh] = useState<{ key: WebsiteKey; secret: string } | null>(null);
  const [confirmingRevoke, setConfirmingRevoke] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  async function loadKeys() {
    try {
      setKeys(await getWebsiteKeys());
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load the keys.", "Gagal memuat kunci."));
    }
  }

  useEffect(() => {
    const task = window.setTimeout(async () => {
      const role = await getCurrentUserRole();
      setIsOwner(role === "owner");
      if (role === "owner") await loadKeys();
    }, 0);
    return () => window.clearTimeout(task);
  }, []);

  const activeCount = keys.filter((key) => !key.revokedAt).length;
  const supabase = supabaseSettings();
  const envLines = [`BIZNIZER_SUPABASE_URL=${supabase.url}`, `BIZNIZER_SUPABASE_KEY=${supabase.key}`, `BIZNIZER_WEBSITE_KEY=${fresh?.secret ?? PLACEHOLDER_KEY}`].join("\n");

  async function copy(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(id);
      window.setTimeout(() => setCopied((current) => (current === id ? null : current)), 2500);
    } catch {
      setStatus(text("Could not copy. Select the text and copy it yourself.", "Gagal menyalin. Pilih teksnya lalu salin sendiri."));
    }
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const made = await createWebsiteKey(name);
      setFresh(made);
      setName("");
      setKeys((current) => [made.key, ...current]);
      setStatus(text(`Key "${made.key.name}" made. Copy it now.`, `Kunci "${made.key.name}" dibuat. Salin sekarang.`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not make the key.", "Gagal membuat kunci."));
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(key: WebsiteKey) {
    setConfirmingRevoke(null);
    try {
      await revokeWebsiteKey(key.id);
      if (fresh?.key.id === key.id) setFresh(null);
      await loadKeys();
      setStatus(text(`"${key.name}" revoked. The website can no longer reach the shop with it.`, `"${key.name}" dicabut. Situs web tidak bisa lagi terhubung ke toko dengan kunci ini.`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not revoke the key.", "Gagal mencabut kunci."));
    }
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Website", "Situs web")} subtitle={t("Link your own online store", "Hubungkan toko online Anda sendiri")} />
      <div className="mx-auto max-w-3xl space-y-6 p-6 sm:p-10">
        <p aria-live="polite" className="text-sm text-muted">{status ? tx(status) : isOwner === null ? t("Loading...", "Memuat...") : ""}</p>
        <p aria-live="polite" className="sr-only">{copied ? t("Copied to the clipboard", "Tersalin ke papan klip") : ""}</p>

        {isOwner === false ? (
          <section className="surface p-6">
            <h2 className="text-xl font-semibold">{t("For the owner only", "Khusus pemilik")}</h2>
            <p className="mt-2 text-sm text-muted">{t("Only the shop's owner can link a website, because the website records sales in the shop.", "Hanya pemilik toko yang dapat menghubungkan situs web, karena situs web mencatat penjualan di toko.")}</p>
          </section>
        ) : null}

        {isOwner ? (
          <>
            <section className="surface p-6">
              <h2 className="text-xl font-semibold">{t("Your website and Biznizer, together", "Situs web Anda dan Biznizer, bersama")}</h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                {t(
                  "Your website keeps taking orders and payments. Biznizer keeps the stock, the customers, the sales and the books. Once they are linked:",
                  "Situs web Anda tetap menerima pesanan dan pembayaran. Biznizer mengurus stok, pelanggan, penjualan, dan pembukuan. Setelah terhubung:",
                )}
              </p>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-muted">
                {STEPS.map((step) => <li key={step.en}>{tx(step)}</li>)}
              </ul>
            </section>

            {demoMode ? (
              <section className="surface-soft p-5 text-sm leading-6">
                <h2 className="font-semibold">{t("Demo mode", "Mode demo")}</h2>
                <p className="mt-1 text-muted">{t("This copy keeps the shop's data in this browser, so a website cannot reach it. You can try making keys here; to link a real website, use Biznizer with Supabase.", "Salinan ini menyimpan data toko di browser ini, sehingga situs web tidak bisa menjangkaunya. Anda bisa mencoba membuat kunci di sini; untuk menghubungkan situs web sungguhan, gunakan Biznizer dengan Supabase.")}</p>
              </section>
            ) : null}

            <section className="surface p-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 className="text-xl font-semibold">{t("1. Make a website key", "1. Buat kunci situs web")}</h2>
                <span className="pill bg-ink/5 text-muted">{t(`${activeCount} of ${MAX_ACTIVE_WEBSITE_KEYS} in use`, `${activeCount} dari ${MAX_ACTIVE_WEBSITE_KEYS} dipakai`)}</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-muted">
                {t(
                  "A website key records sales and adds customers, so treat it like the shop's till key: it belongs only in the website's server settings. Never put it in the website's pages, a chat or an email, and revoke it if it leaks.",
                  "Kunci situs web mencatat penjualan dan menambahkan pelanggan, jadi perlakukan seperti kunci kasir toko: hanya boleh ada di pengaturan server situs web. Jangan pernah menaruhnya di halaman situs, obrolan, atau email, dan cabut jika bocor.",
                )}
              </p>
              <form className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end" onSubmit={(event) => void handleCreate(event)}>
                <label className="block text-sm font-semibold text-ink">
                  {t("Which website", "Situs web yang mana")}
                  <input className="input-field" maxLength={WEBSITE_KEY_NAME_MAX} placeholder={t("e.g. vinoux.com", "mis. vinoux.com")} required value={name} onChange={(event) => setName(event.target.value)} />
                </label>
                <button className="primary-btn min-h-11" disabled={busy || !name.trim() || activeCount >= MAX_ACTIVE_WEBSITE_KEYS} type="submit">{busy ? t("Making...", "Membuat...") : t("Make key", "Buat kunci")}</button>
              </form>
              {activeCount >= MAX_ACTIVE_WEBSITE_KEYS ? <p className="mt-2 text-xs text-brand-strong">{t("That's the most a shop can have. Revoke one you no longer use first.", "Sudah mencapai batas. Cabut kunci yang tidak dipakai lagi terlebih dahulu.")}</p> : null}

              {fresh ? (
                <div aria-labelledby="fresh-key-title" className="mt-6 rounded-2xl border border-gold/40 bg-gold/10 p-4" role="region">
                  <h3 className="font-semibold" id="fresh-key-title">{t(`Your key for "${fresh.key.name}"`, `Kunci Anda untuk "${fresh.key.name}"`)}</h3>
                  <p className="mt-1 text-sm text-muted">{t("Copy it now. It is shown only this once; Biznizer keeps only a fingerprint of it, so it cannot show it again.", "Salin sekarang. Kunci hanya ditampilkan sekali ini; Biznizer hanya menyimpan sidik jarinya, jadi tidak bisa menampilkannya lagi.")}</p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <label className="sr-only" htmlFor="fresh-key">{t("Website key", "Kunci situs web")}</label>
                    <input className="input-field mt-0 min-w-0 flex-1 font-mono text-xs" id="fresh-key" readOnly value={fresh.secret} onFocus={(event) => event.target.select()} />
                    <button className="primary-btn min-h-11" onClick={() => void copy("fresh-key", fresh.secret)} type="button">{copied === "fresh-key" ? t("Copied", "Tersalin") : t("Copy key", "Salin kunci")}</button>
                  </div>
                  <p className="mt-3 text-xs text-muted">{t("The settings in step 2 already include this key.", "Pengaturan di langkah 2 sudah berisi kunci ini.")}</p>
                  <button className="secondary-btn mt-3 min-h-11" onClick={() => setFresh(null)} type="button">{t("I've saved it, hide the key", "Sudah disimpan, sembunyikan kunci")}</button>
                </div>
              ) : null}
            </section>

            <section className="surface p-6">
              <h2 className="text-xl font-semibold">{t("2. Put it in the website's settings", "2. Masukkan ke pengaturan situs web")}</h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                {t(
                  "Add these three lines to the website's server settings: its .env.local file on the computer that runs it, or the environment settings at its host (Vercel, for example). Then restart or redeploy the website.",
                  "Tambahkan tiga baris ini ke pengaturan server situs web: file .env.local di komputer yang menjalankannya, atau pengaturan environment di hostingnya (misalnya Vercel). Lalu mulai ulang atau deploy ulang situs web.",
                )}
              </p>
              <div className="mt-3 overflow-hidden rounded-xl border border-ink/10 bg-white/70">
                <pre className="overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs leading-5 text-ink" id="website-env">{envLines}</pre>
                <div className="flex justify-end border-t border-ink/10 bg-white/50 px-2 py-1.5">
                  <button aria-describedby="website-env" className="secondary-btn min-h-11 px-3 py-2 text-xs" onClick={() => void copy("website-env", envLines)} type="button">
                    {copied === "website-env" ? t("Copied", "Tersalin") : t("Copy settings", "Salin pengaturan")}
                  </button>
                </div>
              </div>
              {!fresh ? <p className="mt-2 text-xs leading-5 text-muted">{t(`Replace ${PLACEHOLDER_KEY} with your key, or make a new key above to have it filled in.`, `Ganti ${PLACEHOLDER_KEY} dengan kunci Anda, atau buat kunci baru di atas agar terisi otomatis.`)}</p> : null}
              <p className="mt-3 text-xs leading-5 text-muted">
                {t(
                  "The first two lines are Biznizer's public address, the same one every browser that opens Biznizer gets. Only the website key is secret. The website's setup guide (docs/biznizer.md in its code) explains the rest.",
                  "Dua baris pertama adalah alamat publik Biznizer, sama dengan yang diterima setiap browser yang membuka Biznizer. Hanya kunci situs web yang rahasia. Panduan penyiapan situs web (docs/biznizer.md di kodenya) menjelaskan sisanya.",
                )}
              </p>
            </section>

            <section className="surface p-6">
              <h2 className="text-xl font-semibold">{t("3. Use the same SKUs", "3. Gunakan SKU yang sama")}</h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                {t(
                  "The website names each product by its SKU, so every product it sells needs exactly the same SKU in the ",
                  "Situs web menyebut setiap produk dengan SKU-nya, jadi setiap produk yang dijual harus memiliki SKU yang sama persis di ",
                )}
                <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href="/catalog">{t("catalog", "katalog")}</Link>
                {t(
                  ", with its stock at the main shop. A SKU the catalog doesn't have keeps the order waiting until a product is given that SKU.",
                  ", beserta stoknya di toko utama. SKU yang tidak ada di katalog membuat pesanan menunggu sampai ada produk dengan SKU tersebut.",
                )}
              </p>
              <p className="mt-2 text-sm leading-6 text-muted">
                {t("Website orders show on ", "Pesanan dari situs web tampil di ")}
                <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href="/orders">{t("Orders", "Pesanan")}</Link>
                {t(
                  ", with how they were paid and any gift card to write in the note. Refunds and returns are done in both places: on the website's payment dashboard, and as a return on the sale here.",
                  ", beserta cara pembayaran dan kartu ucapan yang perlu ditulis di catatan. Pengembalian dana dan retur dilakukan di dua tempat: di dasbor pembayaran situs web, dan sebagai retur pada penjualan di sini.",
                )}
              </p>
            </section>

            <section className="surface p-6">
              <h2 className="text-xl font-semibold">{t("Your website keys", "Kunci situs web Anda")}</h2>
              {keys.length === 0 ? <p className="mt-2 text-sm text-muted">{t("No keys yet.", "Belum ada kunci.")}</p> : null}
              <ul className="mt-3 divide-y divide-ink/10">
                {keys.map((key) => (
                  <li className={`flex flex-wrap items-center justify-between gap-3 py-3 text-sm ${key.revokedAt ? "opacity-60" : ""}`} key={key.id}>
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">
                        {key.name} <span className="font-mono text-xs font-normal text-muted">…{key.hint}</span>
                      </p>
                      <p className="text-xs text-muted">
                        {t(`Made ${formatDate(key.createdAt, { dateStyle: "medium" })}`, `Dibuat ${formatDate(key.createdAt, { dateStyle: "medium" })}`)}
                        {" · "}
                        {key.revokedAt
                          ? t(`Revoked ${formatDate(key.revokedAt, { dateStyle: "medium" })}`, `Dicabut ${formatDate(key.revokedAt, { dateStyle: "medium" })}`)
                          : key.lastUsedAt
                            ? t(`Last used ${formatDate(key.lastUsedAt)}`, `Terakhir dipakai ${formatDate(key.lastUsedAt)}`)
                            : t("Not used yet", "Belum dipakai")}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`pill ${key.revokedAt ? "bg-ink/5 text-muted" : "bg-success-soft text-success"}`}>{key.revokedAt ? t("Revoked", "Dicabut") : t("Active", "Aktif")}</span>
                      {key.revokedAt ? null : confirmingRevoke === key.id ? (
                        <>
                          <button className="min-h-11 rounded-lg bg-brand-strong px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-ink" onClick={() => void handleRevoke(key)} type="button">{t("Revoke now", "Cabut sekarang")}</button>
                          <button className="min-h-11 rounded-lg px-3 py-1.5 text-xs font-semibold text-muted transition hover:bg-white/70" onClick={() => setConfirmingRevoke(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <button aria-label={t(`Revoke ${key.name}`, `Cabut ${key.name}`)} className="min-h-11 rounded-lg px-3 py-1.5 text-xs font-semibold text-brand-strong transition hover:bg-danger-soft" onClick={() => setConfirmingRevoke(key.id)} type="button">{t("Revoke", "Cabut")}</button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs leading-5 text-muted">{t("A revoked key stops working at once. Orders already handed over stay on Orders.", "Kunci yang dicabut langsung berhenti berfungsi. Pesanan yang sudah masuk tetap ada di Pesanan.")}</p>
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}
