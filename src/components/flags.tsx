import { useId } from "react";

// Small flag images for the language switch. Drawn as SVG because Windows does not
// render flag emoji (it shows the letters "GB" / "ID" instead), and icons are never emoji.

const flagClass = "h-3.5 w-5 shrink-0 overflow-hidden rounded-[3px] ring-1 ring-ink/15";

/** United Kingdom, standing for English. */
export function FlagEnglish() {
  const id = useId();
  return (
    <svg aria-hidden="true" className={flagClass} viewBox="0 0 60 30">
      <clipPath id={`${id}-s`}><path d="M0,0 v30 h60 v-30 z" /></clipPath>
      <clipPath id={`${id}-t`}><path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z" /></clipPath>
      <g clipPath={`url(#${id}-s)`}>
        <path d="M0,0 v30 h60 v-30 z" fill="#012169" />
        <path d="M0,0 L60,30 M60,0 L0,30" stroke="#fff" strokeWidth="6" />
        <path clipPath={`url(#${id}-t)`} d="M0,0 L60,30 M60,0 L0,30" stroke="#C8102E" strokeWidth="4" />
        <path d="M30,0 v30 M0,15 h60" stroke="#fff" strokeWidth="10" />
        <path d="M30,0 v30 M0,15 h60" stroke="#C8102E" strokeWidth="6" />
      </g>
    </svg>
  );
}

/** Indonesia. */
export function FlagIndonesia() {
  return (
    <svg aria-hidden="true" className={flagClass} viewBox="0 0 3 2">
      <rect fill="#CE1126" height="1" width="3" />
      <rect fill="#fff" height="1" width="3" y="1" />
    </svg>
  );
}
