import { STUDIO_GLSL } from "./studioGlsl";
// Shared liquid-chrome illustration shader (same material language as the hero: silver metal lit only by a procedural studio).
// Orthographic raymarch of real geometry, one scene per `uKind`. Only kind 0 (AI PhotoVault) exists so far.
export const ART_FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;
uniform float uTime;
uniform float uKind;
// Per-frame scene parameters computed on the CPU (positions, radii, rotations). This keeps all trigonometry out of the per-pixel loops.
uniform vec4 uA[40];
uniform vec4 uB[40];

float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h*h*k*.25; }
float smax(float a, float b, float k){ return -smin(-a, -b, k); }
float capsule(vec3 p, vec3 a, vec3 b, float r){ vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba)/dot(ba, ba), 0., 1.); return length(pa - ba*h) - r; }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float hash(float n){ return fract(sin(n*12.9898)*43758.5453); }

// ---------- AI PhotoVault: nine polished plates with liquid chrome flowing between them ----------
float plate(vec3 p, float y, float r, float h){
  p.y -= y;
  p.y += .09*dot(p.xz, p.xz)/(r*r) - .045;                  // a very slight dish, so each polished face carries a reflection gradient
  vec2 d = vec2(length(p.xz) - r + .05, abs(p.y) - h + .05);
  return min(max(d.x, d.y), 0.) + length(max(d, 0.)) - .05;
}
float stackScene(vec3 p, float t){
  float pitch = uB[0].x;
  float plates = 1e3;
  for (int i = 0; i < 9; i++){
    vec4 pl = uA[31 + i];                                    // y, cos, sin, radius
    vec3 q = p;
    q.xz = vec2(q.x*pl.y - q.z*pl.z, q.x*pl.z + q.z*pl.y);
    plates = min(plates, plate(q, pl.x, pl.w, .045));
  }
  float liq = 1e3;
  for (int i = 0; i < 24; i++){ vec4 d = uA[i]; liq = smin(liq, length(p - d.xyz) - d.w, .5); }
  for (int k = 0; k < 7; k++){
    vec4 d = uA[24 + k];                                     // x, y0, z, radius
    liq = smin(liq, capsule(p, vec3(d.x, d.y, d.z), vec3(d.x, d.y + pitch, d.z), d.w), .4);
  }
  return smin(plates, liq, .26);
}

// ---------- AI Hub: connected droplets stretch toward the nucleus, merge, then separate, keeping thin strands ----------
float hubScene(vec3 p, float t){
  p.xz *= rot(t*.07); p.yz *= rot(.35 + .1*sin(t*.11));
  vec3 w = p + .07*sin(p.yzx*2.6 + t*.4);
  float d = length(w) - (.52 + .035*sin(t*.5));
  d = smin(d, length(w - vec3(.15, .1, -.1)*(1. + .3*sin(t*.3))) - .40, .3);
  d = smin(d, length(w + vec3(.2, .12, .05)) - .34, .3);
  for (int i = 0; i < 14; i++){
    vec4 c = uA[i], e = uB[i];                               // centre+radius; stretched end+merge amount
    d = smin(d, capsule(p, c.xyz, e.xyz, c.w), .22 + .3*e.w);
    d = smin(d, capsule(p, vec3(0.), c.xyz, .034 + .02*e.w), .2);   // the thin connection is always there
  }
  return d*.7;
}

// ---------- Second Brain: chrome nodes that breathe, joined by filaments that carry travelling swellings ----------
float brainScene(vec3 p, float t){
  p.xz *= rot(t*.09); p.yz *= rot(.25 + .15*sin(t*.1));
  float d = 1e3;
  for (int i = 0; i < 12; i++){
    vec4 a = uA[i];                                          // node centre + radius
    d = smin(d, length(p - a.xyz) - a.w, .06);
    for (int m = 0; m < 3; m++){
      vec4 eb = uB[i*3 + m];                                 // other end + travelling-swelling position
      vec3 pa = p - a.xyz, ba = eb.xyz - a.xyz;
      float u = clamp(dot(pa, ba)/dot(ba, ba), 0., 1.);
      float rr = .018 + .035*exp(-pow((u - eb.w)*4., 2.));
      d = smin(d, length(pa - ba*u) - rr, .05);
    }
  }
  return d*.8;
}

// ---------- Prompt Library: thin metallic leaves that fan open and closed, edges bending and flowing ----------
float leaf(vec3 q, float bend){
  // each leaf curves in two directions: it cups across its width and sweeps along its length
  q.z += bend*(q.x - .25)*(q.x - .25) + .55*q.y*q.y*(q.x*.8 + .2);
  float w = .09 + .32*clamp((q.x - .28)/1.15, 0., 1.);
  float tip = 1.40 - q.x;
  // a rounded (not pointed) outline: the width eases to zero toward the tip
  float d2 = max(max(abs(q.y) - w*sqrt(clamp(tip*3.2, 0., 1.)), .28 - q.x), q.x - 1.40 - .01);
  return max(d2, abs(q.z) - .028) - .02;
}
float leavesScene(vec3 p, float t){
  p.xy *= rot(.15 + .06*sin(t*.12));
  p.yz *= rot(.52);
  float d = 1e3;
  for (int i = 0; i < 22; i++){
    vec4 r = uA[i], f = uB[i];                               // cos/sin around the hub, cos/sin tilt; flow amplitude, phase, bend
    vec3 q = p;
    q.xy = vec2(q.x*r.x - q.y*r.y, q.x*r.y + q.y*r.x);
    q.yz = vec2(q.y*r.z - q.z*r.w, q.y*r.w + q.z*r.z);
    float flow = f.x*sin(f.y + q.x*2.6);
    d = smin(d, leaf(q + vec3(0., 0., flow), f.z), .10);
  }
  float ringR = .30 + .02*sin(t*.6);
  vec2 rq = vec2(length(p.xy) - ringR, p.z*1.4);
  d = smin(d, length(rq) - .07, .14);
  d = smax(d, -(length(p.xy) - .2), .05);
  return d*.55;
}

// ---------- GeoFusion: a terraced chrome terrain; a slow liquid wave moves its contours ----------
float terrainH(vec2 x, float t, float dist){
  x *= 1.35;
  float h = .62*sin(x.x*.8 + t*.12 + sin(x.y*.5)) + .52*sin(x.y*.95 - t*.10 + 1.3*sin(x.x*.6)) + .34*sin((x.x + x.y)*1.5 + t*.2);
  h += .22*sin(x.x*1.9 - x.y*1.1 + t*.15) + .16*sin(x.y*2.6 + x.x*.7 - t*.12);
  h += .16*sin(x.x*2.1 + x.y*1.3 - t*.42);                 // the travelling wave
  float k = 3.4, y = h*k, f = fract(y);
  float terr = floor(y) + smoothstep(.12, .88, f);          // terraces with soft, rounded risers
  y = mix(terr, y, smoothstep(5., 11., dist));              // the steps relax into smooth contours with distance: no stepping at the horizon
  return y/k*.62;
}

float stackMap(vec3 q){
  float t = uTime;
  vec3 p = q;
  p.yz *= rot(.20);                                          // nearly side-on, like the reference, so the gaps and the liquid read
  p.xz *= rot(.35 + .05*sin(t*.2));                          // and turn it very slowly
  return stackScene(p, t)*.9;
}

float map(vec3 q){
  // cheap bounding sphere: far from the object the distance is just the distance to the sphere, so rays skip the expensive scene
  float bound = uKind < .5 ? 2.25 : uKind < 1.5 ? 2.25 : uKind < 2.5 ? 2.1 : 2.0;
  if (uKind < 3.5){ float bs = length(q) - bound; if (bs > .12) return bs; }
  if (uKind < .5) return stackMap(q);
  if (uKind < 1.5) return hubScene(q, uTime);
  if (uKind < 2.5) return brainScene(q, uTime);
  if (uKind < 3.5) return leavesScene(q, uTime);
  return (q.y - terrainH(q.xz, uTime, length(q - vec3(0., 1.35, 4.2))))*.42;
}

vec3 normalAt(vec3 p){
  const vec2 e = vec2(1., -1.)*.003;
  return normalize(e.xyy*map(p + e.xyy) + e.yyx*map(p + e.yyx) + e.yxy*map(p + e.yxy) + e.xxx*map(p + e.xxx));
}

${STUDIO_GLSL}
void main(){
  vec2 frag = gl_FragCoord.xy/uRes*2. - 1.;
  bool terrain = uKind > 3.5;
  float S = uKind < .5 ? 2.5 : uKind < 1.5 ? 1.95 : uKind < 2.5 ? 2.0 : 1.85;
  vec3 ro, rd;
  if (terrain){
    ro = vec3(0., 1.35, 4.2);
    rd = normalize(vec3(frag.x*.62, frag.y*.62 - .40, -1.));
  } else {
    vec2 uv = frag*S;
    if (dot(uv, uv) > S*S*1.08) { gl_FragColor = vec4(0.); return; }
    ro = vec3(uv, 4.); rd = vec3(0., 0., -1.);
  }
  float t = 0., minD = 1e3, hit = 0.;
  vec3 q = ro;
  for (int i = 0; i < 80; i++){
    q = ro + rd*t;
    float d = map(q);
    minD = min(minD, d);
    if (d < (terrain ? .0012*(1. + t*.5) : .0014)){ hit = 1.; break; }
    t += d;
    if (t > (terrain ? 26. : 8.)) break;
  }
  float px = terrain ? .004 : S*2./uRes.x;
  float cov = hit > .5 ? 1. : smoothstep(px*1.4, 0., minD);
  if (terrain) cov *= smoothstep(17., 7., t);                  // the far terrain dissolves into the panel
  if (cov <= 0.) { gl_FragColor = vec4(0.); return; }
  vec3 n = normalAt(q);
  vec3 r = reflect(rd, n);
  float fres = pow(1. - max(dot(n, -rd), 0.), 4.);
  float ao = clamp(map(q + n*.16)/.16, .3, 1.);
  vec3 col = studio(r)*mix(vec3(.93, .94, .96), vec3(1.), fres)*mix(.55, 1., ao);
  if (uKind > 3.5) col *= .74;                                 // the terrain faces the sky head-on: pull it back so it keeps its midtones
  col = tone(col);
  gl_FragColor = vec4(col*cov, cov);
}`;
