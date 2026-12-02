# Architecture

**Stack:** Vite 8 + React 19 + TypeScript (strict), WebGL with hand-written shaders (an earlier Three.js scene was replaced; see the design reports), GSAP (entrances only, ScrollTrigger for card reveals), self-hosted Space Grotesk + IBM Plex Mono via `@fontsource`.

**Why Vite, not Next.js:** Phase 1 is a static public page. Every other app on this machine is Next/Node and already owns its own server; a static bundle served on loopback adds no runtime to a 16 GB machine. Phase 2 will add a *separate small Node server* (auth + private metadata API); the static bundle can be served by it, so the public/private boundary lives server-side, not in client routing. Next.js would be reasonable too; the decision is cheap to revisit before Phase 2.

**Why plain Three.js over React Three Fiber:** one scene, custom shaders, tight lifecycle control (pause off-screen/hidden tab), ~0 extra dependencies.

```
index.html            static no-JS fallback content, OG metadata
src/data/projects.ts  PUBLIC project schema (no URLs/hosts/ports) + leak test
src/scene/            PortalScene (lazy chunk), node slots shared with SVG fallback
src/components/       Hero (+constellation links), Gallery (+dialog), ProjectArt (procedural), Chrome
src/lib/motion.tsx    motion preference (OS setting or visitor toggle) + on-screen hook
```

**Graceful degradation ladder:** WebGL scene → (no WebGL / context lost) static SVG composition → (no JS) semantic HTML list in `index.html`. Reduced-motion or the Pause control renders one composed still frame and stops all CSS/GSAP/canvas motion (`data-motion="off"`).

**Constellation:** six real `<a href="#card-…">` links positioned each frame from projected 3-D ring positions; labels on hover/focus; the card grid is always the primary path.

**Budgets (measured, production build):** initial JS 357 kB (122 kB gzip) incl. React+GSAP; lazy 3-D chunk 536 kB (134 kB gzip); CSS 5 kB gzip; fonts ≈ 60 kB woff2. Particles 1900 desktop / 650 mobile; DPR cap 1.75 / 1.25; render loop stops off-screen, in hidden tabs, and when paused.

**Phase 2 metadata schema (planned, not built):** id, title, description, category, status, publicVisible, publicDemoUrl, privateLaunchUrl, image, accessPolicy, order, tags. Private fields live only in a server-side config file (0600), never in the client bundle.

**Ports:** dev/preview 127.0.0.1:8860 (free; chosen to sit beside GeoFusion's 885x). Nothing is exposed via Tailscale yet.
