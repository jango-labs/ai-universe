import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Loopback only. No proxying, no remote calls; nothing here reads any other app.
// The gateway API lives in the loopback portal server. This forwards /api from the loopback homepage to it, so the footer's relative /portal link works on this origin too.
const api = { "/api": { target: process.env.PORTAL_PROXY_TARGET ?? "http://127.0.0.1:8861" } };
export default defineConfig({
  plugins: [react()],
  server: { allowedHosts: [".ts.net"], host: "127.0.0.1", port: Number(process.env.PORT ?? 8860), strictPort: true, proxy: api },
  preview: { allowedHosts: [".ts.net"], host: "127.0.0.1", port: Number(process.env.PORT ?? 8860), strictPort: true, proxy: api },
  build: { target: "es2022", chunkSizeWarningLimit: 700, rollupOptions: { input: { main: "index.html", portal: "portal.html" } } },
  test: { environment: "node", include: ["test/**/*.test.ts"] },
});
