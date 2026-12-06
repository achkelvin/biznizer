"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { LocaleControls } from "@/components/locale-controls";
import { isAuthDisabled } from "@/lib/env";
import { useLocale } from "@/lib/locale";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { createClient } from "@/lib/supabase/client";

type NavItem = {
  href: string;
  label: [en: string, id: string];
  icon: ReactNode;
  /** Roles that can see the link. Omit for everyone, including signed-out visitors. */
  roles?: StoreRole[];
};

type NavGroup = { label: [en: string, id: string]; items: NavItem[] };

const MANAGERS: StoreRole[] = ["owner", "manager"];

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg aria-hidden="true" className="h-[18px] w-[18px] shrink-0" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      {children}
    </svg>
  );
}

// To add a feature, add one entry here. `roles` mirrors the access rules in src/lib/supabase/proxy.ts.
const navGroups: NavGroup[] = [
  {
    label: ["Overview", "Ringkasan"],
    items: [
      { href: "/", label: ["Dashboard", "Dasbor"], icon: <Icon><rect height="7" rx="1.5" width="7" x="3" y="3" /><rect height="7" rx="1.5" width="7" x="14" y="3" /><rect height="7" rx="1.5" width="7" x="3" y="14" /><rect height="7" rx="1.5" width="7" x="14" y="14" /></Icon> },
      { href: "/analytics", label: ["Analytics", "Analitik"], icon: <Icon><path d="M4 20V10M10 20V4M16 20v-7M21 20H3" /></Icon> },
      { href: "/reports", label: ["Reports", "Laporan"], roles: MANAGERS, icon: <Icon><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5M10 13h6M10 17h6" /></Icon> },
      { href: "/accounting", label: ["Accounting", "Akuntansi"], roles: ["owner"], icon: <Icon><path d="M5 5a2 2 0 0 1 2-2h12v15H7a2 2 0 0 0-2 2z" /><path d="M5 20a2 2 0 0 0 2 1h12v-3M9 8h6M9 12h4" /></Icon> },
      { href: "/assets", label: ["Fixed assets", "Aset tetap"], roles: ["owner"], icon: <Icon><rect height="11" rx="1.5" width="18" x="3" y="6" /><path d="M7 17v3M17 17v3M3 11h18M9 6V4h6v2" /></Icon> },
      { href: "/expenses", label: ["Expenses", "Biaya"], roles: MANAGERS, icon: <Icon><rect height="14" rx="2.5" width="18" x="3" y="6" /><path d="M3 10h18M7 15h4" /></Icon> },
      { href: "/debts", label: ["Debts", "Utang piutang"], roles: MANAGERS, icon: <Icon><path d="M7 7h11l-3-3M17 17H6l3 3" /></Icon> },
      { href: "/capital", label: ["Owner's capital", "Modal usaha"], roles: ["owner"], icon: <Icon><path d="M12 3v18M16 7.5c0-1.6-1.8-2.5-4-2.5s-4 .9-4 2.6c0 3.9 8 2 8 5.9 0 1.7-1.8 2.5-4 2.5s-4-.9-4-2.5" /></Icon> },
    ],
  },
  {
    label: ["Sell", "Jual"],
    items: [
      { href: "/pos", label: ["Point of sale", "Kasir"], icon: <Icon><path d="M3 5h2l2.2 10.2a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.8L20 8H6.2" /><circle cx="9.5" cy="19.5" r="1.2" /><circle cx="17" cy="19.5" r="1.2" /></Icon> },
      { href: "/shifts", label: ["Shifts", "Shift kasir"], icon: <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></Icon> },
      { href: "/sales", label: ["Sales", "Penjualan"], icon: <Icon><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></Icon> },
      { href: "/orders", label: ["Online orders", "Pesanan online"], icon: <Icon><path d="M5 8h14l-1.2 12H6.2z" /><path d="M9 8a3 3 0 0 1 6 0" /></Icon> },
      { href: "/online-store", label: ["Online store", "Toko online"], roles: MANAGERS, icon: <Icon><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></Icon> },
      { href: "/invoices", label: ["Invoices", "Invoice"], roles: MANAGERS, icon: <Icon><rect height="18" rx="2" width="14" x="5" y="3" /><path d="M9 8h6M9 12h6M9 16h3" /></Icon> },
      { href: "/customers", label: ["Customers", "Pelanggan"], roles: MANAGERS, icon: <Icon><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></Icon> },
      { href: "/tiers", label: ["Customer tiers", "Tier pelanggan"], roles: MANAGERS, icon: <Icon><path d="M12 3 4 7l8 4 8-4z" /><path d="m4 12 8 4 8-4M4 17l8 4 8-4" /></Icon> },
      { href: "/partners", label: ["Partners", "Rekanan"], roles: MANAGERS, icon: <Icon><circle cx="8" cy="8" r="3" /><circle cx="16.5" cy="8.5" r="2.5" /><path d="M2.5 20a5.5 5.5 0 0 1 11 0M14 14.2a4.5 4.5 0 0 1 7.5 3.8" /></Icon> },
      { href: "/vouchers", label: ["Vouchers", "Voucher"], roles: MANAGERS, icon: <Icon><path d="M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z" /><path d="M10 7v10" strokeDasharray="2 2" /></Icon> },
      { href: "/promos", label: ["Promos & stamps", "Promo & stempel"], roles: MANAGERS, icon: <Icon><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" /><circle cx="7.5" cy="7.5" r="1.5" /></Icon> },
      { href: "/bundles", label: ["Bundles", "Paket"], roles: MANAGERS, icon: <Icon><rect height="12" rx="2" width="18" x="3" y="9" /><path d="M12 9v12M3 13h18M12 9c-1.5-3-5-4-5-1.5S10 9 12 9c2 0 5-.5 5-1.5S13.5 6 12 9z" /></Icon> },
    ],
  },
  {
    label: ["Operate", "Operasional"],
    items: [
      { href: "/catalog", label: ["Catalog", "Katalog"], roles: MANAGERS, icon: <Icon><path d="M20.6 13.4 13.4 20.6a1.4 1.4 0 0 1-2 0L3 12.2V3h9.2l8.4 8.4a1.4 1.4 0 0 1 0 2z" /><circle cx="7.5" cy="7.5" r="1.2" /></Icon> },
      { href: "/inventory", label: ["Inventory", "Stok"], roles: MANAGERS, icon: <Icon><path d="m3 8 9-5 9 5v8l-9 5-9-5z" /><path d="m3 8 9 5 9-5M12 13v8" /></Icon> },
      { href: "/stock-count", label: ["Stock count", "Stok opname"], roles: MANAGERS, icon: <Icon><rect height="17" rx="2" width="12" x="6" y="4" /><path d="M9.5 4V3h5v1M9 12.5l2 2 4-4.5" /></Icon> },
      { href: "/consignment", label: ["Consignment", "Konsinyasi"], roles: MANAGERS, icon: <Icon><rect height="10" rx="1.5" width="10" x="3" y="10" /><path d="M3 14h10M8 10V7.5A3.5 3.5 0 0 1 11.5 4H19M16 1.5 19 4l-3 2.5" /></Icon> },
      { href: "/locations", label: ["Locations", "Lokasi"], roles: MANAGERS, icon: <Icon><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" /></Icon> },
      { href: "/transfers", label: ["Transfers", "Transfer stok"], roles: MANAGERS, icon: <Icon><path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5" /></Icon> },
      { href: "/pricing", label: ["Pricing", "Harga"], roles: MANAGERS, icon: <Icon><rect height="18" rx="2.5" width="14" x="5" y="3" /><path d="M9 7h6M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01" /></Icon> },
      { href: "/price-lists", label: ["Price lists", "Daftar harga"], roles: MANAGERS, icon: <Icon><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" /></Icon> },
      { href: "/materials", label: ["Materials", "Bahan baku"], roles: MANAGERS, icon: <Icon><path d="M9 3h6M10 3v4.5a5 5 0 1 0 4 0V3" /><path d="M8.5 14h7" /></Icon> },
      { href: "/suppliers", label: ["Suppliers", "Pemasok"], roles: MANAGERS, icon: <Icon><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7" /><circle cx="7" cy="17.5" r="1.6" /><circle cx="17" cy="17.5" r="1.6" /></Icon> },
      { href: "/production", label: ["Production", "Produksi"], roles: MANAGERS, icon: <Icon><path d="M10 3h4M11 3v5.5L5.6 18a2 2 0 0 0 1.8 3h9.2a2 2 0 0 0 1.8-3L13 8.500V3" /><path d="M8 15h8" /></Icon> },
    ],
  },
  {
    label: ["People", "Karyawan"],
    items: [
      { href: "/staff", label: ["Staff", "Karyawan"], roles: MANAGERS, icon: <Icon><circle cx="9" cy="8" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0M16 11h5M18.5 8.5v5" /></Icon> },
      { href: "/attendance", label: ["Attendance", "Absensi"], roles: MANAGERS, icon: <Icon><rect height="16" rx="2" width="18" x="3" y="5" /><path d="M3 10h18M8 3v4M16 3v4M9 15l2 2 4-4" /></Icon> },
      { href: "/payroll", label: ["Payroll", "Penggajian"], roles: ["owner"], icon: <Icon><rect height="12" rx="2" width="18" x="3" y="6" /><circle cx="12" cy="12" r="2.5" /><path d="M6.5 9.5v5M17.5 9.5v5" /></Icon> },
    ],
  },
  {
    label: ["Admin", "Admin"],
    items: [
      { href: "/settings", label: ["Settings", "Pengaturan"], roles: MANAGERS, icon: <Icon><circle cx="12" cy="12" r="3" /><path d="M12 2.5v3M12 18.5v3M4.2 6.2l2.1 2.1M17.7 15.7l2.1 2.1M2.5 12h3M18.5 12h3M4.2 17.8l2.1-2.1M17.7 8.3l2.1-2.1" /></Icon> },
      { href: "/team", label: ["Team", "Tim"], roles: ["owner"], icon: <Icon><circle cx="9" cy="8" r="3.2" /><path d="M3 20a6 6 0 0 1 12 0M16 5.2a3.2 3.2 0 0 1 0 5.6M18 14.500a6 6 0 0 1 3 5.500" /></Icon> },
      { href: "/connections", label: ["Connections", "Koneksi"], roles: ["owner"], icon: <Icon><path d="M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0V8zM12 17v4" /></Icon> },
      { href: "/website", label: ["Website", "Situs web"], roles: ["owner"], icon: <Icon><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></Icon> },
    ],
  },
];

// Pages without the app's menu: the login screen, and the public online store customers see.
const HIDDEN_ON = ["/login", "/shop"];

function isCurrent(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { language, roleLabel } = useLocale();
  const demoMode = isAuthDisabled();
  const [role, setRole] = useState<StoreRole | null>(demoMode ? "owner" : null);
  const [signedIn, setSignedIn] = useState(false);
  // The drawer remembers which page it was opened on, so navigating closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const isOpen = openOn === pathname;
  const t = (label: [string, string]) => (language === "id" ? label[1] : label[0]);

  useEffect(() => {
    if (demoMode) return; // No login in demo mode: the role is fixed to owner above.
    let active = true;
    const load = async () => {
      try {
        // The session kept in the browser: the proxy has already checked the login for this page.
        const { data } = await createClient().auth.getSession();
        const currentRole = data.session ? await getCurrentUserRole() : null;
        if (!active) return;
        setSignedIn(Boolean(data.session));
        setRole(currentRole);
      } catch {
        // Missing Supabase config or no network: keep the signed-out menu.
      }
    };

    void load();
    let unsubscribe = () => {};
    try {
      // Deferred: calling Supabase auth inside this callback can wait on itself (see the Supabase docs).
      const { data } = createClient().auth.onAuthStateChange(() => { window.setTimeout(() => void load(), 0); });
      unsubscribe = () => data.subscription.unsubscribe();
    } catch {
      // Same as above.
    }
    return () => { active = false; unsubscribe(); };
  }, [demoMode]);

  if (HIDDEN_ON.some((path) => pathname.startsWith(path))) return <>{children}</>;

  async function signOut() {
    await createClient().auth.signOut();
    router.replace("/login");
  }

  const groups = navGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.roles || (role !== null && item.roles.includes(role))) }))
    .filter((group) => group.items.length > 0);

  return (
    <div className="app-content flex min-h-screen flex-1 flex-col lg:pl-[17rem]">
      <div className="glass-bar sticky top-0 z-30 flex h-14 items-center justify-between px-4 lg:hidden">
        <Link className="text-[11px] font-bold uppercase tracking-[0.28em] text-brand-strong" href="/">Biznizer</Link>
        <button aria-controls="app-sidebar" aria-expanded={isOpen} aria-label={language === "id" ? "Buka menu" : "Open menu"} className="rounded-xl p-2 text-ink hover:bg-white/60" onClick={() => setOpenOn(isOpen ? null : pathname)} type="button">
          <Icon><path d="M4 7h16M4 12h16M4 17h16" /></Icon>
        </button>
      </div>

      {isOpen ? <button aria-label={language === "id" ? "Tutup menu" : "Close menu"} className="fixed inset-0 z-40 bg-ink/25 backdrop-blur-[2px] lg:hidden" onClick={() => setOpenOn(null)} type="button" /> : null}

      <aside className={`glass-sidebar fixed inset-y-0 left-0 z-50 flex w-[17rem] max-w-[85vw] flex-col p-4 transition-[translate,visibility] duration-300 lg:visible lg:m-3 lg:translate-x-0 lg:rounded-[28px] ${isOpen ? "translate-x-0" : "invisible -translate-x-full"}`} id="app-sidebar">
        <div className="flex items-center gap-3 px-2 pb-5 pt-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-ink text-sm font-bold text-on-dark shadow-[0_6px_14px_rgba(30,42,35,0.25)]">B</span>
          <div>
            <p className="text-[15px] font-semibold leading-tight text-ink">Biznizer</p>
            <p className="text-xs text-muted">{role ? <span>{roleLabel(role)}</span> : language === "id" ? "Ruang kerja toko" : "Store workspace"}</p>
          </div>
        </div>

        <nav aria-label={language === "id" ? "Navigasi utama" : "Main navigation"} className="-mx-1 flex-1 space-y-5 overflow-y-auto px-1 [scrollbar-width:thin]">
          {groups.map((group) => (
            <div key={group.label[0]}>
              <p className="px-3 pb-1.5 text-[11px] font-bold uppercase tracking-[0.2em] text-subtle">{t(group.label)}</p>
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const current = isCurrent(pathname, item.href);
                  return (
                    <li key={item.href}>
                      <Link aria-current={current ? "page" : undefined} className={`sidebar-link ${current ? "sidebar-link-active" : ""}`} href={item.href}>
                        {item.icon}
                        {t(item.label)}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="mt-4 space-y-3 border-t border-ink/10 pt-4">
          <LocaleControls />
          {demoMode ? (
            <p className="rounded-xl bg-brand-soft/80 px-3 py-2 text-xs leading-5 text-brand-strong">{language === "id" ? "Mode demo: tanpa login, data hanya di browser ini." : "Demo mode: no login, data stays in this browser."}</p>
          ) : signedIn ? (
            <button className="sidebar-link w-full" onClick={() => void signOut()} type="button">
              <Icon><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" /></Icon>
              {language === "id" ? "Keluar" : "Sign out"}
            </button>
          ) : (
            <Link className="sidebar-link" href="/login">
              <Icon><path d="M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3M14 16l4-4-4-4M18 12H8" /></Icon>
              {language === "id" ? "Masuk" : "Sign in"}
            </Link>
          )}
        </div>
      </aside>

      {children}
    </div>
  );
}
