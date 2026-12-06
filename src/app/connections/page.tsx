"use client";

// Owners connect an AI assistant here (Claude, or any app that speaks MCP, the Model Context
// Protocol), so they can ask about the shop in plain words. The assistant reaches /api/mcp
// with a connection key made on this page, and it can only read: see src/lib/mcp/tools.ts.

import { useEffect, useState, type FormEvent } from "react";

import { AppNav } from "@/components/top-nav";
import { isAuthDisabled } from "@/lib/env";
import { text, useLocale, type Text } from "@/lib/locale";
import { KEY_NAME_MAX, MAX_ACTIVE_KEYS, createMcpKey, getMcpKeys, revokeMcpKey, type McpKey } from "@/lib/mcp/keys";
import type { McpToolName } from "@/lib/mcp/tools";
import { getCurrentUserRole } from "@/lib/supabase/auth";

const TOOL_LABELS: Record<McpToolName, Text> = {
  shop_overview: text("Today and this month at a glance", "Ringkasan hari ini dan bulan ini"),
  sales_summary: text("Sales, profit and best sellers for any dates", "Penjualan, laba, dan produk terlaris untuk tanggal apa pun"),
  list_products: text("Products, prices and stock", "Produk, harga, dan stok"),
  recent_sales: text("The latest sales", "Penjualan terbaru"),
  find_customers: text("Customers, their visits and spending", "Pelanggan, kunjungan, dan belanjanya"),
  online_orders: text("Online orders", "Pesanan online"),
  money_owed: text("Money owed to and by the shop", "Piutang dan utang toko"),
};

const EXAMPLE_QUESTIONS: Text[] = [
  text("How did this week's sales compare with last week?", "Bagaimana penjualan minggu ini dibanding minggu lalu?"),
  text("Which perfumes are running low?", "Parfum mana yang stoknya menipis?"),
  text("Who still owes us money, and since when?", "Siapa yang masih berutang, dan sejak kapan?"),
  text("Which online orders are still waiting?", "Pesanan online mana yang masih menunggu?"),
];

const PLACEHOLDER_KEY = "bzk_YOUR_KEY";

function CopyBlock({ id, label, value, copied, onCopy }: { id: string; label: string; value: string; copied: boolean; onCopy: (id: string, value: string) => void }) {
  const { t } = useLocale();
  return (
    <div className="mt-2 overflow-hidden rounded-xl border border-ink/10 bg-white/70">
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs leading-5 text-ink" id={id}>{value}</pre>
      <div className="flex justify-end border-t border-ink/10 bg-white/50 px-2 py-1.5">
        <button aria-describedby={id} className="secondary-btn min-h-11 px-3 py-2 text-xs" onClick={() => onCopy(id, value)} type="button">
          {copied ? t("Copied", "Tersalin") : label}
        </button>
      </div>
    </div>
  );
}

export default function ConnectionsPage() {
  const { formatDate, t, tx } = useLocale();
  const demoMode = isAuthDisabled();
  const [isOwner, setIsOwner] = useState<boolean | null>(null);
  const [keys, setKeys] = useState<McpKey[]>([]);
  const [name, setName] = useState("");
  const [status, setStatus] = useState<Text | null>(null);
  const [busy, setBusy] = useState(false);
  // The key just made. Shown until the owner says it is saved; after that nobody can see it again.
  const [fresh, setFresh] = useState<{ key: McpKey; secret: string } | null>(null);
  const [confirmingRevoke, setConfirmingRevoke] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  async function loadKeys() {
    try {
      setKeys(await getMcpKeys());
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load the keys.", "Gagal memuat kunci."));
    }
  }

  useEffect(() => {
    const task = window.setTimeout(async () => {
      setOrigin(window.location.origin);
      const role = await getCurrentUserRole();
      setIsOwner(role === "owner");
      if (role === "owner") await loadKeys();
    }, 0);
    return () => window.clearTimeout(task);
  }, []);

  const activeCount = keys.filter((key) => !key.revokedAt).length;
  const endpoint = `${origin || "https://your-biznizer-address"}/api/mcp`;
  const shownKey = fresh?.secret ?? PLACEHOLDER_KEY;
  const claudeCodeCommand = `claude mcp add --transport http biznizer ${endpoint} --header "Authorization: Bearer ${shownKey}"`;
  const desktopConfig = JSON.stringify(
    { mcpServers: { biznizer: { command: "npx", args: ["-y", "mcp-remote", endpoint, "--header", "Authorization:${BIZNIZER_AUTH}"], env: { BIZNIZER_AUTH: `Bearer ${shownKey}` } } } },
    null,
    2,
  );
  const onThisComputerOnly = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(origin);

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
      const made = await createMcpKey(name);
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

  async function handleRevoke(key: McpKey) {
    setConfirmingRevoke(null);
    try {
      await revokeMcpKey(key.id);
      if (fresh?.key.id === key.id) setFresh(null);
      await loadKeys();
      setStatus(text(`"${key.name}" revoked. Assistants using it are cut off.`, `"${key.name}" dicabut. Asisten yang memakainya terputus.`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not revoke the key.", "Gagal mencabut kunci."));
    }
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Connections", "Koneksi")} subtitle={t("Ask an AI assistant about your shop", "Tanya asisten AI tentang toko Anda")} />
      <div className="mx-auto max-w-3xl space-y-6 p-6 sm:p-10">
        <p aria-live="polite" className="text-sm text-muted">{status ? tx(status) : isOwner === null ? t("Loading...", "Memuat...") : ""}</p>
        <p aria-live="polite" className="sr-only">{copied ? t("Copied to the clipboard", "Tersalin ke papan klip") : ""}</p>

        {isOwner === false ? (
          <section className="surface p-6">
            <h2 className="text-xl font-semibold">{t("For the owner only", "Khusus pemilik")}</h2>
            <p className="mt-2 text-sm text-muted">{t("Only the shop's owner can connect an assistant, because it can read the shop's figures and customers.", "Hanya pemilik toko yang dapat menghubungkan asisten, karena asisten dapat membaca angka dan data pelanggan toko.")}</p>
          </section>
        ) : null}

        {isOwner ? (
          <>
            <section className="surface p-6">
              <h2 className="text-xl font-semibold">{t("Connect Claude to Biznizer", "Hubungkan Claude ke Biznizer")}</h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                {t(
                  "Claude, or any AI app that supports MCP, can then answer questions about your shop from your own records. It can only read: it cannot sell, change prices, or delete anything.",
                  "Claude, atau aplikasi AI lain yang mendukung MCP, lalu bisa menjawab pertanyaan tentang toko Anda dari catatan Anda sendiri. Asisten hanya bisa membaca: tidak bisa menjual, mengubah harga, atau menghapus apa pun.",
                )}
              </p>
              <h3 className="mt-5 text-sm font-semibold">{t("What it can read", "Yang bisa dibaca")}</h3>
              <ul className="mt-2 flex flex-wrap gap-2">
                {(Object.keys(TOOL_LABELS) as McpToolName[]).map((tool) => <li className="pill bg-brand-soft text-brand-strong" key={tool}>{tx(TOOL_LABELS[tool])}</li>)}
              </ul>
              <h3 className="mt-5 text-sm font-semibold">{t("Things you can ask", "Contoh pertanyaan")}</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
                {EXAMPLE_QUESTIONS.map((question) => <li key={question.en}>{tx(question)}</li>)}
              </ul>
            </section>

            {demoMode ? (
              <section className="surface-soft p-5 text-sm leading-6">
                <h2 className="font-semibold">{t("Demo mode", "Mode demo")}</h2>
                <p className="mt-1 text-muted">{t("This copy keeps the shop's data in this browser, where the server cannot read it. Any key works here and the assistant sees sample products only. With Supabase, the assistant reads the real figures and each key is checked.", "Salinan ini menyimpan data toko di browser ini, yang tidak bisa dibaca server. Kunci apa pun berfungsi di sini dan asisten hanya melihat produk contoh. Dengan Supabase, asisten membaca angka sebenarnya dan setiap kunci diperiksa.")}</p>
              </section>
            ) : null}

            <section className="surface p-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 className="text-xl font-semibold">{t("1. Make a key", "1. Buat kunci")}</h2>
                <span className="pill bg-ink/5 text-muted">{t(`${activeCount} of ${MAX_ACTIVE_KEYS} in use`, `${activeCount} dari ${MAX_ACTIVE_KEYS} dipakai`)}</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-muted">
                {t(
                  "Make one key for each computer or app. A key lets the assistant read sales, stock, customers' names and phone numbers, and online orders, so treat it like a password: don't share it or post it anywhere, and revoke it if it leaks.",
                  "Buat satu kunci untuk setiap komputer atau aplikasi. Kunci memungkinkan asisten membaca penjualan, stok, nama dan nomor telepon pelanggan, serta pesanan online, jadi perlakukan seperti kata sandi: jangan dibagikan atau diunggah, dan cabut jika bocor.",
                )}
              </p>
              <form className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end" onSubmit={(event) => void handleCreate(event)}>
                <label className="block text-sm font-semibold text-ink">
                  {t("What it's for", "Untuk apa")}
                  <input className="input-field" maxLength={KEY_NAME_MAX} placeholder={t("e.g. Claude on my laptop", "mis. Claude di laptop saya")} required value={name} onChange={(event) => setName(event.target.value)} />
                </label>
                <button className="primary-btn min-h-11" disabled={busy || !name.trim() || activeCount >= MAX_ACTIVE_KEYS} type="submit">{busy ? t("Making...", "Membuat...") : t("Make key", "Buat kunci")}</button>
              </form>
              {activeCount >= MAX_ACTIVE_KEYS ? <p className="mt-2 text-xs text-brand-strong">{t("That's the most a shop can have. Revoke one you no longer use first.", "Sudah mencapai batas. Cabut kunci yang tidak dipakai lagi terlebih dahulu.")}</p> : null}

              {fresh ? (
                <div aria-labelledby="fresh-key-title" className="mt-6 rounded-2xl border border-gold/40 bg-gold/10 p-4" role="region">
                  <h3 className="font-semibold" id="fresh-key-title">{t(`Your key for "${fresh.key.name}"`, `Kunci Anda untuk "${fresh.key.name}"`)}</h3>
                  <p className="mt-1 text-sm text-muted">{t("Copy it now. It is shown only this once; Biznizer keeps only a fingerprint of it, so it cannot show it again.", "Salin sekarang. Kunci hanya ditampilkan sekali ini; Biznizer hanya menyimpan sidik jarinya, jadi tidak bisa menampilkannya lagi.")}</p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <label className="sr-only" htmlFor="fresh-key">{t("Connection key", "Kunci koneksi")}</label>
                    <input className="input-field mt-0 min-w-0 flex-1 font-mono text-xs" id="fresh-key" readOnly value={fresh.secret} onFocus={(event) => event.target.select()} />
                    <button className="primary-btn min-h-11" onClick={() => void copy("fresh-key", fresh.secret)} type="button">{copied === "fresh-key" ? t("Copied", "Tersalin") : t("Copy key", "Salin kunci")}</button>
                  </div>
                  <p className="mt-3 text-xs text-muted">{t("The setup steps below already include this key.", "Langkah penyiapan di bawah sudah berisi kunci ini.")}</p>
                  <button className="secondary-btn mt-3 min-h-11" onClick={() => setFresh(null)} type="button">{t("I've saved it, hide the key", "Sudah disimpan, sembunyikan kunci")}</button>
                </div>
              ) : null}
            </section>

            <section className="surface p-6">
              <h2 className="text-xl font-semibold">{t("2. Add it to your assistant", "2. Tambahkan ke asisten Anda")}</h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                {t("Biznizer's address for assistants:", "Alamat Biznizer untuk asisten:")} <code className="break-all rounded bg-ink/5 px-1.5 py-0.5 font-mono text-xs text-ink">{endpoint}</code>
              </p>
              {onThisComputerOnly ? (
                <p className="mt-2 text-xs leading-5 text-brand-strong">{t("This address only works on this computer. Once Biznizer is online, open this page from its web address to get one that works anywhere.", "Alamat ini hanya berfungsi di komputer ini. Setelah Biznizer online, buka halaman ini dari alamat webnya untuk mendapatkan alamat yang berfungsi di mana saja.")}</p>
              ) : null}
              {!fresh ? <p className="mt-2 text-xs leading-5 text-muted">{t(`Replace ${PLACEHOLDER_KEY} with your key, or make a new key above to have it filled in.`, `Ganti ${PLACEHOLDER_KEY} dengan kunci Anda, atau buat kunci baru di atas agar terisi otomatis.`)}</p> : null}

              <h3 className="mt-6 font-semibold">Claude Code</h3>
              <p className="mt-1 text-sm text-muted">{t("Run this once in a terminal. Claude Code keeps the key in its settings on this computer.", "Jalankan sekali di terminal. Claude Code menyimpan kunci di pengaturannya di komputer ini.")}</p>
              <CopyBlock copied={copied === "claude-code"} id="claude-code" label={t("Copy command", "Salin perintah")} onCopy={(id, value) => void copy(id, value)} value={claudeCodeCommand} />

              <h3 className="mt-6 font-semibold">Claude Desktop</h3>
              <p className="mt-1 text-sm leading-6 text-muted">
                {t(
                  "In Claude Desktop, open Settings, then Developer, then Edit Config, and add this to claude_desktop_config.json (keep any servers already there). Save, then restart Claude. It needs Node.js on the computer.",
                  "Di Claude Desktop, buka Settings, lalu Developer, lalu Edit Config, dan tambahkan ini ke claude_desktop_config.json (pertahankan server yang sudah ada). Simpan, lalu mulai ulang Claude. Membutuhkan Node.js di komputer.",
                )}
              </p>
              <CopyBlock copied={copied === "claude-desktop"} id="claude-desktop" label={t("Copy settings", "Salin pengaturan")} onCopy={(id, value) => void copy(id, value)} value={desktopConfig} />
              <p className="mt-3 text-xs leading-5 text-muted">{t("Adding Biznizer under Connectors in claude.ai needs a sign-in Biznizer doesn't offer yet, so use one of the ways above.", "Menambahkan Biznizer lewat Connectors di claude.ai memerlukan proses masuk yang belum tersedia di Biznizer, jadi gunakan salah satu cara di atas.")}</p>
            </section>

            <section className="surface p-6">
              <h2 className="text-xl font-semibold">{t("Your keys", "Kunci Anda")}</h2>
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
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}
