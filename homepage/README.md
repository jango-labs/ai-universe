# The AI Universe — Phase 1 (public homepage)

Standalone project; does not touch any existing app. Start here, then see `docs/`.

```bash
npm install
npm run dev        # http://127.0.0.1:8860  (loopback only)
npm run build      # typecheck + production bundle in dist/
npm run preview    # serve dist/ on 8860
npm test           # public-data schema + leak tests
npm run audit      # dependency audit (prod)
```
Dev-only: add `?nogl` to the URL to force the no-WebGL fallback.

**Edit projects:** `src/data/projects.ts` (typed, public-safe only). **Edit colors/layout:** `src/styles.css` tokens at top.
**Not built (awaiting approval):** private portal, auth, deployment, Tailscale exposure, contact info, other app redesigns.
Docs: ARCHITECTURE, DESIGN_DIRECTION, SECURITY_PLAN, `docs/screenshots/`.

**Geography attribution:** GeoFusion artwork uses Natural Earth 1:110m land (public domain) via the `world-atlas` package, baked to `src/data/land110.json`.
**Art notes:** cinematic hero and project artwork are described in `docs/CINEMATIC_INTEGRATION_REPORT.md`.
