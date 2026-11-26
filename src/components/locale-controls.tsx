"use client";

import { FlagEnglish, FlagIndonesia } from "@/components/flags";
import { useLocale, type Language } from "@/lib/locale";

const languages: Array<{ id: Language; name: string; Flag: () => React.JSX.Element }> = [
  { id: "en", name: "English", Flag: FlagEnglish },
  { id: "id", name: "Indonesia", Flag: FlagIndonesia },
];

function GlobeIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" />
    </svg>
  );
}

/** Language switch: a language icon, then one button per language with its flag and name. */
export function LanguageSwitch() {
  const { language, setLanguage, t } = useLocale();

  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-subtle" title={t("Language", "Bahasa")}><GlobeIcon /></span>
      <div aria-label={t("Language", "Bahasa")} className="segmented grid flex-1 grid-cols-2" role="group">
        {languages.map(({ id, name, Flag }) => (
          <button aria-pressed={language === id} className="flex items-center justify-center gap-1.5 px-2 py-1.5 font-semibold" key={id} lang={id} onClick={() => setLanguage(id)} type="button">
            <Flag />
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

function CoinIcon() {
  return (
    <svg aria-hidden="true" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" />
      <path d="M15 9.5c-.6-1-1.7-1.5-3-1.5-1.7 0-3 .9-3 2s1.3 1.7 3 2 3 .9 3 2-1.3 2-3 2c-1.3 0-2.4-.5-3-1.5M12 6.5v11" />
    </svg>
  );
}

export function LocaleControls() {
  const { currency, rate, rateStatus, setCurrency, t } = useLocale();

  return (
    <div className="space-y-2 text-xs">
      <LanguageSwitch />
      <div className="flex items-center gap-2">
        <span className="text-subtle" title={t("Currency", "Mata uang")}><CoinIcon /></span>
        <div aria-label={t("Currency", "Mata uang")} className="segmented grid flex-1 grid-cols-2" role="group">
          {(["USD", "IDR"] as const).map((option) => <button aria-pressed={currency === option} className="px-2 py-1.5 font-semibold" key={option} onClick={() => setCurrency(option)} type="button">{option === "USD" ? "$ USD" : "Rp IDR"}</button>)}
        </div>
      </div>
      <p className="px-1 text-[11px] text-subtle">1 USD = {Math.round(rate).toLocaleString("id-ID")} IDR · {rateStatus === "live" ? t("live", "terkini") : t("cached", "tersimpan")}</p>
    </div>
  );
}
