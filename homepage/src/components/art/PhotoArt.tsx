// AI PhotoVault: a TEMPORARY optical-light study. The intended anchor is one approved photograph of the owner's; none has
// been provided, so this is abstract light and optics (no generated "photo", no screenshots). On hover/focus the
// viewfinder frame tightens and a soft light pass crosses the lens.
const BLADES = Array.from({ length: 7 }, (_, i) => { const k = Math.acos(26 / 66), phi = (i / 7) * Math.PI * 2, p = (a: number) => `${(Math.cos(a) * 66).toFixed(1)},${(Math.sin(a) * 66).toFixed(1)}`; return `M${p(phi - k)} L${p(phi + k)}`; });
const BOKEH = [[88, 168, 20, 0.16], [138, 126, 11, 0.2], [186, 188, 28, 0.1], [452, 190, 17, 0.14], [418, 40, 12, 0.18], [64, 70, 8, 0.2], [244, 36, 9, 0.16]];

export default function PhotoArt() {
  return (
    <svg viewBox="0 0 500 240" preserveAspectRatio="xMidYMid slice" className="art-svg pv">
      <defs>
        <linearGradient id="pvBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#031017" /><stop offset="1" stopColor="#082833" /></linearGradient>
        <radialGradient id="pvBloom" cx=".5" cy=".5" r=".5"><stop offset="0" stopColor="#9dd2d6" stopOpacity=".6" /><stop offset=".4" stopColor="#2f9db6" stopOpacity=".22" /><stop offset="1" stopColor="#2f9db6" stopOpacity="0" /></radialGradient>
        <radialGradient id="pvLeak" cx=".5" cy=".5" r=".5"><stop offset="0" stopColor="#8a86d8" stopOpacity=".45" /><stop offset="1" stopColor="#7774BB" stopOpacity="0" /></radialGradient>
        <linearGradient id="pvStreak" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#9dd2d6" stopOpacity="0" /><stop offset=".5" stopColor="#e6fffc" stopOpacity=".95" /><stop offset="1" stopColor="#2f9db6" stopOpacity="0" /></linearGradient>
        <linearGradient id="pvPass" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#d5fff9" stopOpacity="0" /><stop offset=".5" stopColor="#d5fff9" stopOpacity=".22" /><stop offset="1" stopColor="#d5fff9" stopOpacity="0" /></linearGradient>
        <linearGradient id="pvRing" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#d5fff9" stopOpacity=".7" /><stop offset=".5" stopColor="#2f9db6" stopOpacity=".25" /><stop offset="1" stopColor="#7774BB" stopOpacity=".5" /></linearGradient>
        <filter id="pvBlur"><feGaussianBlur stdDeviation="1.4" /></filter><filter id="pvBlur2"><feGaussianBlur stdDeviation="10" /></filter>
        <clipPath id="pvClip"><rect width="500" height="240" /></clipPath>
      </defs>
      <rect width="500" height="240" fill="url(#pvBg)" />
      <circle cx="338" cy="104" r="190" fill="url(#pvBloom)" /><circle cx="448" cy="26" r="120" fill="url(#pvLeak)" />
      <g filter="url(#pvBlur)">{BOKEH.map(([x, y, r, o], i) => <circle key={i} cx={x} cy={y} r={r} fill="none" stroke="#9dd2d6" strokeOpacity={o * 1.8} strokeWidth="1.2" />)}</g>

      {/* lens */}
      <g transform="translate(338 104) rotate(-14) scale(1 .94)">
        <circle r="96" fill="none" stroke="url(#pvRing)" strokeWidth="1.2" />
        <circle r="84" fill="none" stroke="#9dd2d6" strokeOpacity=".16" strokeWidth="6" strokeDasharray="1.1 3.6" />
        <circle r="74" fill="#041319" fillOpacity=".55" stroke="#9dd2d6" strokeOpacity=".3" />
        <circle r="58" fill="none" stroke="#7774BB" strokeOpacity=".45" /><circle r="48" fill="none" stroke="#2f9db6" strokeOpacity=".5" />
        {BLADES.map((d, i) => <path key={i} d={d} stroke="#d5fff9" strokeOpacity=".28" strokeWidth=".9" fill="none" />)}
        <circle r="26" fill="#02080b" stroke="#d5fff9" strokeOpacity=".4" /><circle r="12" fill="#9dd2d6" opacity=".35" filter="url(#pvBlur)" />
        <path d="M-60 -38 A72 72 0 0 1 -14 -70" fill="none" stroke="#e6fffc" strokeOpacity=".75" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M40 50 A68 68 0 0 0 66 14" fill="none" stroke="#9dd2d6" strokeOpacity=".5" strokeWidth="1.4" strokeLinecap="round" />
      </g>
      <ellipse cx="338" cy="104" rx="250" ry="2" fill="url(#pvStreak)" /><ellipse cx="338" cy="104" rx="250" ry="9" fill="url(#pvStreak)" opacity=".18" filter="url(#pvBlur2)" />

      {/* viewfinder: tightens on hover/focus; light pass sweeps across */}
      <g clipPath="url(#pvClip)"><rect className="pv-pass" x="-160" y="0" width="150" height="240" fill="url(#pvPass)" transform="skewX(-14)" /></g>
      <g className="pv-frame" fill="none" stroke="#e6fffc" strokeOpacity=".7" strokeWidth="1.4">
        <path d="M24 52 V24 H52" /><path d="M448 24 H476 V52" /><path d="M24 188 V216 H52" /><path d="M476 188 V216 H448" />
        <g strokeOpacity=".16" strokeWidth=".8"><line x1="167" y1="24" x2="167" y2="216" /><line x1="333" y1="24" x2="333" y2="216" /><line x1="24" y1="88" x2="476" y2="88" /><line x1="24" y1="152" x2="476" y2="152" /></g>
        <path d="M322 96 h10 M322 96 v10 M354 96 h-10 M354 96 v10 M322 112 h10 M322 112 v-10 M354 112 h-10 M354 112 v-10" stroke="#9dd2d6" strokeOpacity=".75" />
      </g>
    </svg>
  );
}
