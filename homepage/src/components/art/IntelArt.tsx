import { rng } from "./useCanvasArt";

// GovCon Intelligence: layered briefing sheets, fine analytical traces and a single signal highlight. Synthetic
// geometry only: no text, no numbers, no placeholder bars, nothing that implies a measurement. On hover/focus the
// traces draw in once and the signal answers.
const r = rng(8);
const blob = (cx: number, cy: number, k: number, seed: number) => { let d = ""; for (let i = 0; i <= 56; i++) { const a = (i / 56) * 6.2832, rr = 12 + k * 10 + Math.sin(a * 3 + seed) * 3.4 + Math.sin(a * 5 - seed * 2) * 2; d += `${i ? "L" : "M"}${(cx + Math.cos(a) * rr * 1.15).toFixed(1)},${(cy + Math.sin(a) * rr * 0.8).toFixed(1)}`; } return d + "Z"; };
const trace = (x0: number, y0: number, w: number, h: number, seed: number) => Array.from({ length: 22 }, (_, i) => { const u = i / 21; return `${i ? "L" : "M"}${(x0 + u * w).toFixed(1)},${(y0 + h * (0.5 + 0.3 * Math.sin(u * 5.2 + seed) + 0.16 * Math.sin(u * 11 + seed * 2) - u * 0.34)).toFixed(1)}`; }).join("");
const marks = Array.from({ length: 28 }, (_, i) => ({ x: 292 + (i % 7) * 20 + r() * 2, y: 96 + Math.floor(i / 7) * 22 + r() * 2 }));

export default function IntelArt() {
  return (
    <svg viewBox="0 0 500 240" preserveAspectRatio="xMidYMid slice" className="art-svg gc">
      <defs>
        <linearGradient id="gcBg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#031017" /><stop offset="1" stopColor="#0a2d38" /></linearGradient>
        <linearGradient id="gcSheet" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#9dd2d6" stopOpacity=".12" /><stop offset="1" stopColor="#2f9db6" stopOpacity=".02" /></linearGradient>
        <radialGradient id="gcSig"><stop offset="0" stopColor="#9a97e8" stopOpacity=".7" /><stop offset="1" stopColor="#7774BB" stopOpacity="0" /></radialGradient>
        <filter id="gcShadow"><feGaussianBlur stdDeviation="6" /></filter>
      </defs>
      <rect width="500" height="240" fill="url(#gcBg)" /><circle cx="360" cy="100" r="170" fill="url(#gcSig)" opacity=".2" />

      {[["46,66 232,34 252,214 66,236", 0], ["148,46 338,22 360,200 170,224", 1], ["262,58 452,34 468,208 280,232", 2]].map(([pts, i]) => (
        <g key={String(i)}><polygon points={String(pts)} fill="#000" opacity=".38" transform="translate(5 9)" filter="url(#gcShadow)" /><polygon points={String(pts)} fill="url(#gcSheet)" stroke="#9dd2d6" strokeOpacity=".3" strokeWidth="1" /></g>
      ))}

      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        {/* sheet 1: contour plate */}
        <g stroke="#9dd2d6">{[0, 1, 2, 3, 4].map((k) => <path key={k} className="gc-trace" pathLength={1} d={blob(136, 134, k, 2)} strokeOpacity={0.5 - k * 0.07} strokeWidth=".9" />)}</g>
        {/* sheet 2: analytical traces */}
        <path className="gc-trace" pathLength={1} d={trace(178, 74, 148, 100, 0.6)} stroke="#d5fff9" strokeOpacity=".85" strokeWidth="1.3" />
        <path className="gc-trace" pathLength={1} d={trace(178, 92, 148, 84, 2.1)} stroke="#7774BB" strokeOpacity=".7" strokeWidth="1" />
        <path d="M178 176 H326 M178 76 V176" stroke="#9dd2d6" strokeOpacity=".28" strokeWidth=".8" />
        {/* sheet 3: registration marks and a dashed bearing */}
        <g stroke="#9dd2d6" strokeOpacity=".4" strokeWidth=".8">{marks.map((m, i) => <path key={i} d={`M${m.x - 3} ${m.y} h6 M${m.x} ${m.y - 3} v6`} />)}</g>
        <path className="gc-trace" pathLength={1} d="M20 214 L132 168 L232 138 L330 98 L482 40" stroke="#9dd2d6" strokeOpacity=".6" strokeWidth="1" strokeDasharray="2 5" />
      </g>

      {/* the one signal */}
      <g transform="translate(330 98)"><line x1="-34" x2="34" stroke="#d5fff9" strokeOpacity=".4" /><line y1="-34" y2="34" stroke="#d5fff9" strokeOpacity=".4" />
        <circle r="12" fill="none" stroke="#9a97e8" strokeWidth="1.4" /><circle className="gc-ping" r="12" fill="none" stroke="#9a97e8" strokeWidth="1" /><circle r="2.6" fill="#e6fffc" />
        <path d="M10 -9 L40 -40 H92" fill="none" stroke="#9a97e8" strokeOpacity=".85" /></g>
    </svg>
  );
}
