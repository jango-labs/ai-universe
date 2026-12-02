import { STUDIO_GLSL } from "./studioGlsl";

export const VERT = `attribute vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }`;

// Procedural liquid-chrome sculpture, raymarched in screen space (orthographic) and lit only by the shared studio environment.
export const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;        // canvas size in device px
uniform vec2 uCenter;     // sculpture centre, device px, origin bottom-left
uniform float uScale;     // device px per world unit
uniform float uTime;
uniform vec4 uWalls;      // left, right, bottom, top edges of the hero, device px
uniform vec2 uSquash;     // contact squash (x: along x, y: along y), 0..1
uniform vec2 uTilt;       // pointer tilt of the studio lights

float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h*h*k*.25; }
float smax(float a, float b, float k){ return -smin(-a, -b, k); }
float capsule(vec3 p, vec3 a, vec3 b, float r){ vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba)/dot(ba, ba), 0., 1.); return length(pa - ba*h) - r; }
float ellip(vec3 p, vec3 r){ float k0 = length(p/r); float k1 = length(p/(r*r)); return k0*(k0 - 1.)/k1; }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float shape(vec3 s){
  float t = uTime;
  s.xz *= rot(t*.10); s.xy *= rot(.45 + sin(t*.07)*.35);
  s.x *= 1. + uSquash.x*.55; s.y *= 1. + uSquash.y*.55; s.z *= 1. - (uSquash.x + uSquash.y)*.35;
  vec3 w = s;
  // two low-frequency folds only: soft, substantial waves of metal (no fine ripple)
  w += .22*sin(w.yzx*1.4 + vec3(t*.31, t*.23, t*.27));
  w += .13*sin(w.zxy*3.2 + vec3(t*.43, -t*.37, t*.29));
  float d = capsule(w, vec3(-1.2,-.55,.0), vec3(.15,.6,.2), .58 + .06*sin(t*.4));
  d = smin(d, capsule(w, vec3(.15,.6,.2), vec3(1.3,.05,-.3), .46), .8);
  d = smin(d, capsule(w, vec3(-.35,.05,-.4), vec3(.5,-.8,.3), .46), .75);
  d = smin(d, length(w - vec3(.95,.9,.1)) - .52, .75);
  d = smin(d, length(w - vec3(-.95,.85,-.2)) - .44 - .05*sin(t*.5), .7);
  d = smin(d, length(w - vec3(.2,-.95,.2)) - .40, .7);
  d = smin(d, length(w - vec3(1.35,-.55,.0)) - .34, .7);
  // openings: fewer, softer, with generous blending so the rims read as liquid
  d = smax(d, -ellip(w - vec3(.12,.2,.0), vec3(.39,.58,2.)), .24);
  d = smax(d, -(length((w - vec3(.82,.36,.0)).xy*vec2(1.,1.2)) - .25), .16);
  d = smax(d, -(length((w - vec3(-.66,-.16,.0)).xy) - .22), .16);
  d = smax(d, -(length((w - vec3(.2,-.55,.0)).xy*vec2(1.2,1.)) - .14), .18);
  // stretched, still-thin connections, thick enough to stay clean at display size
  d = smin(d, capsule(w, vec3(.95,.9,.1), vec3(1.85,1.5,.3), .05), .5);
  d = smin(d, capsule(w, vec3(-.95,.85,-.2), vec3(-1.9,1.35,-.1), .045), .5);
  d = smin(d, capsule(w, vec3(.2,-.95,.2), vec3(.75,-1.9,.0), .045), .5);
  return d*.6;
}

float map(vec3 q){
  float d = shape(q);
  // the hero edges are soft constraints: the sculpture is smoothly cut by each wall, so it flattens against it instead of crossing it
  float k = .6;
  d = smax(d, -(uCenter.x - uWalls.x)/uScale - q.x, k);   // left
  d = smax(d, q.x - (uWalls.y - uCenter.x)/uScale, k);    // right
  d = smax(d, -(uCenter.y - uWalls.z)/uScale - q.y, k);   // bottom
  d = smax(d, q.y - (uWalls.w - uCenter.y)/uScale, k);    // top
  return d;
}

vec3 normalAt(vec3 p){
  const vec2 e = vec2(1., -1.)*.006;
  return normalize(e.xyy*map(p + e.xyy) + e.yyx*map(p + e.yyx) + e.yxy*map(p + e.yxy) + e.xxx*map(p + e.xxx));
}

${STUDIO_GLSL}

void main(){
  vec2 p = (gl_FragCoord.xy - uCenter)/uScale;
  float R = 2.6;
  if (dot(p,p) > R*R) { gl_FragColor = vec4(0.); return; }
  vec3 ro = vec3(p, 3.2), rd = vec3(0.,0.,-1.);
  float t = 0., minD = 1e3, hit = 0.;
  vec3 q = ro;
  for (int i = 0; i < 60; i++){
    q = ro + rd*t;
    float d = map(q);
    minD = min(minD, d);
    if (d < .0016){ hit = 1.; break; }
    t += d;
    if (t > 6.4) break;
  }
  float px = 1./uScale;
  float cov = hit > .5 ? 1. : smoothstep(px*1.6, 0., minD);
  if (cov <= 0.) { gl_FragColor = vec4(0.); return; }
  vec3 n = normalAt(q);
  vec3 r = reflect(rd, n);
  r.xy *= rot(uTilt.x*.25); r.yz *= rot(uTilt.y*.2);
  float fres = pow(1. - max(dot(n, -rd), 0.), 4.);
  float ao = clamp(map(q + n*.2)/.2, .4, 1.);
  vec3 col = studio(r)*mix(vec3(.93, .94, .96), vec3(1.), fres)*mix(.6, 1., ao);
  col = tone(col);
  gl_FragColor = vec4(col*cov, cov);
}`;
