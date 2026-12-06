"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { LanguageSwitch } from "@/components/locale-controls";
import { text, useLocale, type Text } from "@/lib/locale";
import { createClient } from "@/lib/supabase/client";

export default function LoginPage() {
  const router = useRouter();
  const { t, tx } = useLocale();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [error, setError] = useState<Text | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const pageTitle = mode === "sign-in" ? t("Sign in", "Masuk") : t("Create account", "Buat akun");

  useEffect(() => {
    document.title = `${pageTitle} · Biznizer`;
  }, [pageTitle]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    const auth = createClient().auth;
    const { data, error: authError } = mode === "sign-in"
      ? await auth.signInWithPassword({ email, password })
      : await auth.signUp({ email, password });
    if (authError) {
      setError(text(authError.message));
      setIsSubmitting(false);
      return;
    }

    if (mode === "sign-up" && !data.session) {
      setError(text("Account created. Check your email to confirm it, then sign in.", "Akun dibuat. Cek email Anda untuk konfirmasi, lalu masuk."));
      setIsSubmitting(false);
      return;
    }

    // Only go back to a page on this site: a path with one leading "/", never "//" or "/\",
    // which browsers read as another site.
    const requested = new URLSearchParams(window.location.search).get("next") ?? "";
    const nextPath = /^\/(?![/\\])/.test(requested) ? requested : "/pos";
    router.replace(nextPath);
    router.refresh();
  }

  return (
    <main className="flex min-h-full flex-1 items-center justify-center px-6 py-12 text-ink">
      <section className="surface w-full max-w-md p-7 sm:p-9">
        <div className="mb-6"><LanguageSwitch /></div>
        <div className="mb-7">
          <p className="text-xs font-bold uppercase tracking-[0.26em] text-brand-strong">Biznizer</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-ink">{mode === "sign-in" ? t("Sign in to your workspace", "Masuk ke ruang kerja Anda") : t("Create your account", "Buat akun Anda")}</h1>
          <p className="mt-3 text-sm leading-6 text-muted">{mode === "sign-in" ? t("Use your Biznizer account.", "Gunakan akun Biznizer Anda.") : t("Create an account, then ask an owner to assign your store role.", "Buat akun, lalu minta pemilik toko menetapkan peran Anda.")}</p>
        </div>

        <form className="space-y-5" onSubmit={(event) => void handleSubmit(event)}>
          <label className="block text-sm font-semibold text-ink">
            Email
            <input required autoComplete="email" className="input-field" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>

          <label className="block text-sm font-semibold text-ink">
            {t("Password", "Kata sandi")}
            <input required autoComplete="current-password" className="input-field" type="password" value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>

          {error ? <p className="rounded-xl border border-danger-line bg-danger-soft px-3 py-2 text-sm text-brand-strong" role="alert">{tx(error)}</p> : null}

          <button className="primary-btn w-full py-4" disabled={isSubmitting} type="submit">
            {isSubmitting ? t("Please wait...", "Mohon tunggu...") : mode === "sign-in" ? t("Sign in", "Masuk") : t("Create account", "Buat akun")}
          </button>

          <button className="w-full py-2 text-sm font-medium text-muted transition hover:text-brand-strong" onClick={() => { setMode(mode === "sign-in" ? "sign-up" : "sign-in"); setError(null); }} type="button">
            {mode === "sign-in" ? t("Create a new account", "Buat akun baru") : t("Already have an account? Sign in", "Sudah punya akun? Masuk")}
          </button>
        </form>
      </section>
    </main>
  );
}