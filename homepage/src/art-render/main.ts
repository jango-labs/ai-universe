// Offline renderer for the five suite illustrations. It is NOT part of the shipped site (not a build entry); tools/art/render-art.mjs drives it
// to render frames of the same procedural chrome scenes, which are then encoded to the looping videos in public/art/.
import { ART_FRAG } from "../components/artShader";
import { KIND_PARAMS, newParamBuffers } from "../components/artParams";

const SIZE = 960, BG = "#08090c";
const gl = document.createElement("canvas"); gl.width = gl.height = SIZE;
const g = gl.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true })!;
const sh = (t: number, s: string) => { const o = g.createShader(t)!; g.shaderSource(o, s); g.compileShader(o); if (!g.getShaderParameter(o, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(o) ?? "shader"); return o; };
const prog = g.createProgram()!;
g.attachShader(prog, sh(g.VERTEX_SHADER, "attribute vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }")); g.attachShader(prog, sh(g.FRAGMENT_SHADER, ART_FRAG)); g.linkProgram(prog); g.useProgram(prog);
const buf = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, buf); g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
const loc = g.getAttribLocation(prog, "a"); g.enableVertexAttribArray(loc); g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
const U = (n: string) => g.getUniformLocation(prog, n);
const PB = newParamBuffers();
const out = document.createElement("canvas"); out.width = out.height = SIZE; const o2 = out.getContext("2d")!;

(window as unknown as { renderFrame: (kind: number, t: number) => string }).renderFrame = (kind, t) => {
  g.viewport(0, 0, SIZE, SIZE); g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT);
  g.uniform2f(U("uRes"), SIZE, SIZE); g.uniform1f(U("uTime"), t); g.uniform1f(U("uKind"), kind);
  const fill = KIND_PARAMS[kind]; if (fill) { fill(t, PB.A, PB.B); g.uniform4fv(U("uA"), PB.A); g.uniform4fv(U("uB"), PB.B); }
  g.drawArrays(g.TRIANGLES, 0, 3);
  o2.fillStyle = BG; o2.fillRect(0, 0, SIZE, SIZE); o2.drawImage(gl, 0, 0);
  return out.toDataURL("image/jpeg", 0.93);
};
