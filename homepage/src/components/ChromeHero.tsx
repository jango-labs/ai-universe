import { useEffect, useRef, useState } from "react";
import { FRAG, VERT } from "./chromeShader";

/**
 * One liquid-chrome sculpture drifting through the hero. A single WebGL canvas raymarches a procedural signed-distance sculpture
 * (folds, lobes, openings, thin connections) with a studio environment reflected in it; physically-motivated silver, no textures.
 * The path is simulated in JS (frame-rate independent, damped soft walls); the shape is flattened against the hero edge by a smooth
 * half-space in the shader, so it visibly compresses on contact and relaxes as it moves away. Nothing here touches React state per frame.
 */

interface Props { still?: boolean; onReady?: () => void }

export default function ChromeHero({ still = false, onReady }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const box = wrap.current; if (!box) return;
    // a fresh canvas per effect run: a lost context cannot be reused (React StrictMode mounts, unmounts and remounts in development)
    const cv = document.createElement("canvas"); cv.className = "chrome-canvas"; box.appendChild(cv);
    const gl = cv.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: still });
    if (!gl) { console.warn("chrome hero: WebGL unavailable, showing the still image"); cv.remove(); setFailed(true); return; }
    const compile = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("shader " + (type === gl.VERTEX_SHADER ? "vert" : "frag") + ": " + (gl.getShaderInfoLog(s) || "no log") + " ctxLost=" + gl.isContextLost()); return s; };
    let prog: WebGLProgram;
    try {
      prog = gl.createProgram()!; gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
    } catch (e) { console.warn("chrome hero shader:", String(e).slice(0, 700)); cv.remove(); setFailed(true); return; }
    gl.useProgram(prog);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = (n: string) => gl.getUniformLocation(prog, n);
    const uRes = U("uRes"), uCenter = U("uCenter"), uScale = U("uScale"), uTime = U("uTime"), uWalls = U("uWalls"), uSquash = U("uSquash"), uTilt = U("uTilt");

    // ---- simulation state (CSS px, origin top-left of the hero) ----
    let W = 1, H = 1, F = 1, scale = 100, px = 1, quality = 1; // F: the floor the sculpture rebounds from (the upper part of the hero on phones, so it never passes behind the copy)
    const pos = { x: 0, y: 0 }, vel = { x: 0, y: 0 };
    const squash = { x: 0, y: 0 };
    const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
    let time = still ? 7.3 : 0, started = false;

    const resize = () => {
      const r = box.getBoundingClientRect(); const nW = Math.max(1, r.width), nH = Math.max(1, r.height);
      const sx = nW / W, sy = nH / H;
      if (started) { pos.x *= sx; pos.y *= sy; pos.y = Math.min(pos.y, H); } // keep the sculpture where it was, proportionally: no jump on resize
      W = nW; H = nH;
      px = Math.min(2, Math.max(window.devicePixelRatio || 1, 1.5)) * quality; // render above 1x so the browser downsamples the edges smoothly
      cv.width = Math.round(W * px); cv.height = Math.round(H * px);
      const narrow = W < 700;
      F = narrow ? H * .6 : H;
      scale = narrow ? Math.min(W * .21, F * .2) : Math.min(H * .205, W * .17);
      if (!started) { pos.x = W * (narrow ? .6 : .84); pos.y = F * .46; started = true; vel.x = -14; vel.y = -6; }
      gl.viewport(0, 0, cv.width, cv.height);
    };
    resize();
    const ro = new ResizeObserver(resize); ro.observe(box);

    const onMove = (e: PointerEvent) => { const r = box.getBoundingClientRect(); tilt.tx = ((e.clientX - r.left) / r.width - .5) * 2; tilt.ty = ((e.clientY - r.top) / r.height - .5) * 2; };
    window.addEventListener("pointermove", onMove, { passive: true });

    // ---- loop ----
    let ang = Math.PI * .96; const cool = { x: 0, y: 0 };
    let raf = 0, last = 0, running = false, visible = true, frames = 0, acc = 0;
    const radius = () => scale * 1.45; // visible half-extent used for contact
    const step = (dt: number) => {
      time += dt;
      // the heading is state: it curves slowly, and flips about the wall normal at each contact, so the sculpture leaves the edge instead of sliding along it
      ang += (.28*Math.sin(time*.17) + .18*Math.sin(time*.11 + 2) + .1*Math.sin(time*.37))*dt;
      cool.x = Math.max(0, cool.x - dt); cool.y = Math.max(0, cool.y - dt);
      const r = radius(), reach = r*.72;
      if (cool.x === 0 && ((pos.x + reach > W && vel.x > 0) || (reach > pos.x && vel.x < 0))) { ang = Math.PI - ang; cool.x = 1.4; }
      if (cool.y === 0 && ((pos.y + reach > F && vel.y > 0) || (reach > pos.y && vel.y < 0))) { ang = -ang; cool.y = 1.4; }
      const speed = (46 + 34*(.5 + .5*Math.sin(time*.19 + 1.3))) * (H / 900);
      let dx = Math.cos(ang), dy = Math.sin(ang);
      // a mild pull toward the middle once an edge has been touched keeps it from lingering there
      const cx = pos.x - W/2, cy = pos.y - F/2;
      const ex = Math.max(0, Math.abs(cx) - (W/2 - r*.85)) / r, ey = Math.max(0, Math.abs(cy) - (F/2 - r*.85)) / r;
      dx -= Math.sign(cx)*ex*.6; dy -= Math.sign(cy)*ey*.6;
      const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
      const k = 1 - Math.exp(-dt*.55);
      vel.x += (dx*speed - vel.x)*k; vel.y += (dy*speed - vel.y)*k;
      // soft walls: damped spring on penetration beyond the visible edge, allowing modest clipping at contact
      const kick = 1 - Math.exp(-dt/.2);
      const hit = (pen: number, v: number, sign: number) => { // sign: +1 for the far wall, -1 for the near wall
        if (pen <= 0) return 0;
        const into = v*sign; // > 0 means moving into the wall
        let dv = -sign*pen*9*dt;                       // gentle spring: the wall gives a little before it pushes back
        if (into > 0) dv -= sign*into*1.7*kick;        // reverse with ~70 % of the speed: soft, weightless rebound
        return dv;
      };
      vel.x += hit(pos.x + reach - W, vel.x, 1) + hit(reach - pos.x, vel.x, -1);
      vel.y += hit(pos.y + reach - F, vel.y, 1) + hit(reach - pos.y, vel.y, -1);
      pos.x += vel.x*dt; pos.y += vel.y*dt;
      // Keep the desktop sculpture in its own visual column, as in the reference.
      if (W >= 700) {
        pos.x = W * (.84 + .045*Math.sin(time*.12));
        pos.y = H * (.46 + .055*Math.sin(time*.16));
      }
      // contact amount drives the squash, eased in and out so it spreads on contact and re-forms afterwards
      // contact depth: starts when the body reaches the edge (centre within r), full at the centre .55r from it
      const depth = (dist: number) => Math.max(0, Math.min(1, (r - dist) / (r*.45)));
      const cxn = Math.max(depth(W - pos.x), depth(pos.x)), cyn = Math.max(depth(F - pos.y), depth(pos.y));
      const e = 1 - Math.exp(-dt*5.5);
      squash.x += (Math.min(1, cxn) - squash.x)*e; squash.y += (Math.min(1, cyn) - squash.y)*e;
      tilt.x += (tilt.tx - tilt.x)*(1 - Math.exp(-dt*1.5)); tilt.y += (tilt.ty - tilt.y)*(1 - Math.exp(-dt*1.5));
    };
    const draw = () => {
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uRes, cv.width, cv.height);
      gl.uniform2f(uCenter, pos.x*px, (H - pos.y)*px);
      gl.uniform1f(uScale, scale*px); gl.uniform1f(uTime, time);
      gl.uniform4f(uWalls, 0, W*px, (H - F)*px, H*px);
      // squash is signed by nothing: it only widens along the wall; the smooth half-space in the shader does the compressing
      gl.uniform2f(uSquash, squash.x, squash.y);
      gl.uniform2f(uTilt, tilt.x, tilt.y);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const frame = (now: number) => {
      raf = 0; if (!running) return;
      const dt = Math.min(.05, last ? (now - last)/1000 : 1/60); last = now;
      step(dt); draw();
      // adapt resolution to the device: drop render scale if frames are slow, never below .6
      acc += dt; frames++;
      if (acc > 2.5) { const avg = acc/frames; if (avg > .024 && quality > .6) { quality = Math.max(.6, quality - .15); resize(); } acc = 0; frames = 0; }
      raf = requestAnimationFrame(frame);
    };
    const start = () => { if (running || still) return; running = true; last = 0; raf = requestAnimationFrame(frame); };
    const stop = () => { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; };
    const sync = () => { if (visible && !document.hidden) start(); else stop(); };
    const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting; sync(); }); io.observe(box);
    document.addEventListener("visibilitychange", sync);
    // expose a tiny hook for visual tests: jump the simulation to a given pose, then render once
    (window as unknown as { __chrome?: unknown }).__chrome = {
      pose(x: number, y: number, vx: number, vy: number) { pos.x = x*W; pos.y = y*H; vel.x = vx; vel.y = vy; ang = Math.atan2(vy, vx); cool.x = cool.y = 0; },
      state() { return { x: pos.x/W, y: pos.y/H, vx: vel.x, vy: vel.y, sq: [squash.x, squash.y] }; },
      stepTo(sec: number) { const n = Math.round(sec*60); for (let i = 0; i < n; i++) step(1/60); draw(); },
    };
    if (still) { draw(); } else { draw(); sync(); }
    onReady?.();
    return () => {
      stop(); io.disconnect(); ro.disconnect(); document.removeEventListener("visibilitychange", sync); window.removeEventListener("pointermove", onMove);
      gl.deleteBuffer(buf); gl.deleteProgram(prog); gl.getExtension("WEBGL_lose_context")?.loseContext(); cv.remove();
    };
  }, [still, onReady]);

  if (failed) return <img className="chrome-still" src="/art/hero-chrome-still.png" alt="" width={1200} height={1200} />;
  return <div ref={wrap} className="chrome-wrap" aria-hidden="true" />;
}
