import { useId } from "react";
import "./universe-logo.css";

/** Decorative brand mark; its containing home link supplies the accessible name. */
export default function UniverseLogo({ motion = true }: { motion?: boolean }) {
  const gradient = `mercury-${useId().replace(/:/g, "")}`;
  return (
    <svg className={`universe-logo${motion ? "" : " is-still"}`} viewBox="0 0 64 64" width="30" height="30" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#b28aff" /><stop offset=".3" stopColor="#f0eaff" />
          <stop offset=".5" stopColor="#8f62e9" /><stop offset=".72" stopColor="#83f4ed" /><stop offset="1" stopColor="#d9dfff" />
        </linearGradient>
      </defs>
      <g fill="none" stroke={`url(#${gradient})`} strokeWidth="3">
        <g className="universe-logo-orbit"><ellipse cx="32" cy="32" rx="25" ry="10" transform="rotate(-24 32 32)" /></g>
        <g className="universe-logo-orbit reverse"><ellipse cx="32" cy="32" rx="25" ry="10" transform="rotate(36 32 32)" /></g>
      </g>
      <circle className="universe-logo-core" cx="32" cy="32" r="5" fill={`url(#${gradient})`} />
    </svg>
  );
}
