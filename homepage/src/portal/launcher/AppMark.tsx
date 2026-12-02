// Lightweight static line artwork for the owner launcher, drawn in the homepage palette. Decorative only (aria-hidden); no canvas, no animation.
export type MarkKind = "agents" | "aperture" | "network" | "ascii" | "intel" | "globe";

const ICE = "#97c6ca", AQUA = "#9ddde0", VIOLET = "#7774BB", TEAL = "#2f9db6";
const line = { fill: "none", stroke: ICE, strokeWidth: 1.1, strokeLinecap: "round" as const, opacity: 0.55 };

function Agents() {
  const pts = Array.from({ length: 11 }, (_, i) => { const a = (i / 11) * Math.PI * 2 - Math.PI / 2; return [100 + Math.cos(a) * 70, 100 + Math.sin(a) * 70] as const; });
  return (<g>
    <circle cx="100" cy="100" r="70" {...line} opacity={0.3} /><circle cx="100" cy="100" r="38" {...line} opacity={0.25} />
    {pts.map(([x, y], i) => <line key={i} x1="100" y1="100" x2={x} y2={y} {...line} opacity={0.22} />)}
    {pts.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={i % 4 === 0 ? 4.5 : 3} fill={i % 4 === 0 ? AQUA : ICE} opacity={i % 4 === 0 ? 1 : 0.7} />)}
    <circle cx="100" cy="100" r="9" fill={VIOLET} /><circle cx="100" cy="100" r="16" {...line} stroke={VIOLET} opacity={0.6} />
    <polyline className="fx fx-signal" pathLength={1} points={`${pts[3][0]},${pts[3][1]} 100,100 ${pts[8][0]},${pts[8][1]}`} fill="none" stroke={AQUA} strokeWidth="2" strokeLinecap="round" />
  </g>);
}
function Aperture() {
  return (<g>
    <circle cx="100" cy="100" r="72" {...line} opacity={0.4} /><circle cx="100" cy="100" r="22" {...line} stroke={AQUA} opacity={0.9} />
    <g className="fx fx-blades">{Array.from({ length: 6 }, (_, i) => <path key={i} d="M100 28 L128 76 L100 100" {...line} opacity={0.7} transform={`rotate(${i * 60} 100 100)`} />)}</g>
    <circle cx="100" cy="100" r="4" fill={AQUA} />
  </g>);
}
function Network() {
  const n: [number, number][] = [[40, 120], [70, 55], [112, 82], [150, 40], [160, 118], [118, 156], [64, 158], [100, 112]];
  const e = [[0, 1], [1, 2], [2, 3], [2, 4], [4, 5], [5, 6], [6, 0], [2, 7], [7, 5], [7, 0], [1, 7]];
  return (<g>
    {e.map(([a, b], i) => <line key={i} x1={n[a][0]} y1={n[a][1]} x2={n[b][0]} y2={n[b][1]} {...line} opacity={0.38} />)}
    <polyline className="fx fx-path" pathLength={1} points={[0, 1, 2, 3].map((i) => n[i].join(",")).join(" ")} fill="none" stroke={AQUA} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    {n.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={i === 2 ? 7 : 3.6} fill={i === 2 ? VIOLET : i % 3 === 0 ? AQUA : ICE} opacity={i === 2 ? 1 : 0.85} />)}
  </g>);
}
function Ascii() {
  const rows = [[28, 96], [28, 70], [44, 120], [28, 84], [44, 56]];
  return (<g>
    {rows.map(([x, w], i) => <g key={i} className={x === 44 ? "fx fx-row fx-row-shift" : "fx fx-row"}><rect x={x} y={44 + i * 22} width={w} height="5" rx="2.5" fill={ICE} opacity={0.5 - i * 0.04} />{i === 0 && <rect x="22" y="44" width="3" height="5" fill={AQUA} />}</g>)}
    <path d="M148 120 L168 134 L148 148" {...line} stroke={AQUA} strokeWidth={2} opacity={1} /><rect x="28" y="156" width="14" height="5" rx="2.5" fill={AQUA} /><rect x="172" y="150" width="2" height="0" />
  </g>);
}
function Intel() {
  const bars = [34, 52, 44, 74, 62, 96, 120];
  return (<g>
    <line x1="24" y1="164" x2="176" y2="164" {...line} opacity={0.4} />
    {bars.map((h, i) => <rect key={i} className="fx fx-bar" style={{ ["--i" as string]: i }} x={30 + i * 21} y={164 - h} width="12" height={h} rx="2" fill={ICE} opacity={0.22 + i * 0.07} />)}
    <polyline points="36,128 57,110 78,118 99,88 120,98 141,62 162,40" {...line} stroke={AQUA} strokeWidth={1.8} opacity={1} />
    <polyline className="fx fx-trend" pathLength={1} points="36,128 57,110 78,118 99,88 120,98 141,62 162,40" fill="none" stroke="#f1f4f3" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="162" cy="40" r="5" fill={VIOLET} />
  </g>);
}
function Globe() {
  return (<g>
    <circle cx="100" cy="100" r="72" {...line} opacity={0.5} />
    <g className="fx fx-mer"><ellipse cx="100" cy="100" rx="30" ry="72" {...line} opacity={0.32} /><ellipse cx="100" cy="100" rx="58" ry="72" {...line} opacity={0.22} /></g>
    <ellipse cx="100" cy="100" rx="72" ry="26" {...line} opacity={0.32} /><line x1="28" y1="100" x2="172" y2="100" {...line} opacity={0.22} />
    <g className="fx fx-pts"><circle cx="118" cy="82" r="4.5" fill={AQUA} /><circle cx="76" cy="118" r="3" fill={TEAL} /><circle cx="130" cy="124" r="3" fill={VIOLET} />
    <circle cx="118" cy="82" r="10" {...line} stroke={AQUA} opacity={0.5} /></g>
    <path className="fx fx-arc" pathLength={1} d="M118 82 Q 82 72 76 118" fill="none" stroke={AQUA} strokeWidth="2" strokeLinecap="round" />
  </g>);
}
const MARKS: Record<MarkKind, () => React.JSX.Element> = { agents: Agents, aperture: Aperture, network: Network, ascii: Ascii, intel: Intel, globe: Globe };

export default function AppMark({ kind }: { kind: MarkKind }) {
  const Mark = MARKS[kind];
  return <svg className="mark-art" viewBox="0 0 200 200" aria-hidden="true" focusable="false"><Mark /></svg>;
}
