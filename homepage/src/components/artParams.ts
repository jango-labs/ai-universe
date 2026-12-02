// Per-frame parameters for the illustration shaders. Each function mirrors the original per-pixel math, moved to the CPU so the GPU
// loops contain no trigonometry. A and B are flat vec4 arrays (40 entries each).
const hash = (n: number) => { const x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const frac = (x: number) => x - Math.floor(x);
const put = (arr: Float32Array, i: number, x: number, y: number, z: number, w: number) => { arr[i*4] = x; arr[i*4 + 1] = y; arr[i*4 + 2] = z; arr[i*4 + 3] = w; };

function stack(t: number, A: Float32Array, B: Float32Array) {
  const cyc = .5 - .5*Math.cos(t*6.28318/12), pitch = .36 + .09*cyc;
  put(B, 0, pitch, 0, 0, 0);
  let n = 0;
  for (let k = 1; k <= 6; k++) for (let j = 0; j < 4; j++) {
    const id = k*5 + j*11, dir = k % 2 === 0 ? 1 : -1, a = id*1.7 + t*dir*(.30 + .07*j), rr = .3 + .8*hash(id + 3);
    put(A, n++, rr*Math.cos(a), (k - 4 + .5)*pitch + .02*Math.sin(t*.8 + id), rr*Math.sin(a), .17 + .05*Math.sin(t*.55 + id*2.1) + .02*j);
  }
  for (let k = 0; k < 7; k++) {
    const id = k*3.1, a = id + t*.22*(k % 2 === 0 ? 1 : -1), rad = .35 + .5*hash(id);
    put(A, 24 + k, rad*Math.cos(a), (k - 4 + .5)*pitch, rad*Math.sin(a), .06 + .025*Math.sin(t*.7 + id));
  }
  for (let i = 0; i < 9; i++) {
    const fi = i - 4, ang = .012*Math.sin(t*.4 + fi);
    put(A, 31 + i, fi*pitch + .010*Math.sin(t*.52 + fi*1.3)*cyc, Math.cos(ang), Math.sin(ang), 1.24 - .010*Math.abs(fi));
  }
}

function hub(t: number, A: Float32Array, B: Float32Array) {
  for (let i = 0; i < 14; i++) {
    const y = 1 - 2*(i + .5)/14, rad = Math.sqrt(1 - y*y), a = i*2.39996, dx = rad*Math.cos(a), dz = rad*Math.sin(a);
    const R = 1.25 + .28*hash(i + 1), ph = frac(t/13 + hash(i + 7)), ap = Math.exp(-(((ph - .5)/.17) ** 2));
    const dist = mix(R, .62, ap*.92);
    const cx = dx*dist + .05*Math.sin(t*.6 + i), cy = y*dist + .05*Math.sin(t*.5 + i*2), cz = dz*dist + .05*Math.sin(t*.4 + i*3);
    const r = (.15 + .06*hash(i + 3))*(1 - .15*ap), stretch = .35*4*ap*(1 - ap);
    put(A, i, cx, cy, cz, r); put(B, i, cx - dx*stretch, cy - y*stretch, cz - dz*stretch, ap);
  }
}

function nodePos(i: number, t: number): [number, number, number] {
  const y = 1 - 2*(i + .5)/12, rad = Math.sqrt(1 - y*y), a = i*2.39996, R = .85 + .3*hash(i + 2);
  return [rad*Math.cos(a)*R + .05*Math.sin(t*.5 + i), y*R + .05*Math.sin(t*.43 + i*1.7), rad*Math.sin(a)*R + .05*Math.sin(t*.37 + i*2.3)];
}
function brain(t: number, A: Float32Array, B: Float32Array) {
  for (let i = 0; i < 12; i++) {
    const [x, y, z] = nodePos(i, t); put(A, i, x, y, z, .12 + .04*Math.sin(t*.7 + i*1.7));
    for (let m = 0; m < 3; m++) {
      const o = 1 + 2*m, [bx, by, bz] = nodePos((i + o) % 12, t);
      put(B, i*3 + m, bx, by, bz, frac(t/9 + hash(i*7 + o))*1.5 - .25);
    }
  }
}

function leaves(t: number, A: Float32Array, B: Float32Array) {
  const open = .5 - .5*Math.cos(t*6.28318/13);
  for (let i = 0; i < 22; i++) {
    const a = i/22*5.5 - 2.8, tilt = i*(.045 + .035*open) - .2;
    put(A, i, Math.cos(-a), Math.sin(-a), Math.cos(tilt), Math.sin(tilt));
    put(B, i, .07*(.4 + open), t*.55 + i*.45, .26 + .12*Math.sin(t*.4 + i*.3), 0);
  }
}

export const KIND_PARAMS = [stack, hub, brain, leaves];
export const hasParams = (kind: number) => kind < KIND_PARAMS.length;
export const newParamBuffers = () => ({ A: new Float32Array(160), B: new Float32Array(160) });
