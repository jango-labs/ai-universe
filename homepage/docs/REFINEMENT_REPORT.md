# Homepage refinement report (2026-10-22)

Before/after screenshots: `docs/screenshots/before/` and `docs/screenshots/after/`. Cinematic direction unchanged (portal, palette, typography, motion); no dependencies added; no app logic, infrastructure or exposure touched.

## Changes
1. **Card readability.** Artwork now has a top-weighted mask (tall cards) or a right-weighted mask (wide cards, container query ≥ 640 px) so it lives away from the copy; bottom/left scrims and a top scrim behind the label row. Labels, status badges and secondary text are brighter (`--ivory-70` .72→.84, `--ivory-50` .56→.66, tagline `#a9c8d4`, badges on a solid dark chip). The ASCII field is dimmer.
2. **Gallery proportions and copy.** Zig-zag 7/5, 7/5, 5/7 grid: every card is ≥ 5 columns, so Prompt Library is no longer cramped. Cards show a one-line plain-language `blurb` (≤ 100 chars, tested); the full `summary` stays in the dialogs. No line-clamping or ellipses. Tablet: Hub and GeoFusion span full width, the rest pair up. Phone: single column, uniform heights.
3. **PhotoVault.** No approved photograph exists in the project and I did not touch your library, so the procedural art was redesigned as a viewfinder scene: ridgelines, low sun, bokeh, thirds grid, corner brackets and a focus point. **Optional asset:** one approved wildlife photo, 1600×1100 JPEG/AVIF under 250 kB; drop it in `public/projects/` and set `image` in `src/data/projects.ts` (card overlay is ready; component wiring is a small follow-up).
4. **Mobile navigation.** Projects and Story stay in the header on phones (44 px targets). Logo/links never collide (390 px: logo ends at 175, links start at 222); logo text hides below 340 px.
5. **Portal messaging.** Removed the "Private portal – soon" pill. Dialog note now reads "This is a private project with no public demo. Nothing here links to it." Footer: "Public showcase · Private projects stay private · No tracking". No launch links, no addresses, no auth added.
6. **Motion/accessibility.** Fixed a real bug: closing one dialog and quickly opening another could close the new one (native `close` event echo). Focus is explicitly restored to the opening button. Off-screen sections now pause ambient CSS animation (`data-offscreen`).

## Checks performed (real browser pane; 1440×900, 1024×768, 768×1024, 390×844)
| Check | Result |
|---|---|
| Horizontal overflow | none at all four sizes |
| Text outside card bounds / one-line titles | none; all titles one line |
| Layout shift (CLS, load → +1.5 s) | 0.012 / 0.020 / 0.035 / 0.043 (budget 0.1) |
| All six dialogs, desktop and phone | open, fit viewport, no x-overflow, close button 44×44, focus lands on close, Esc closes (verified with real key press), focus returns to the card button; rapid open/close ×8 OK |
| Pause/Play | Pause → data-motion=off, 0 running infinite CSS animations, render loop idle (≈2 rAF/s vs ≈90–150/s playing); Play resumes |
| Off-screen | scrolled to the footer: 3 rAF/s, 0 running CSS animations, hero and all cards flagged off-screen |
| Reduced motion | OS preference feeds the same `motion` state as the Pause button (code path verified via the button; OS emulation not available in this pane) |
| No-WebGL fallback | static composition renders (dev `?nogl`) |
| Constellation | six real links with text labels, shown on hover/focus; navigate to cards |
| Contrast (WCAG 2.2 AA) | computed ratios, including worst-case brightest artwork under text: body 12.0, muted 7.5, eyebrow 8.5, card tagline 7.8, blurb 12.8, category label 5.0 (worst case), badge 9.3, dialog 10.6/7.0. All ≥ 4.5:1 |
| Unit tests / typecheck / build / bundle scan | 5/5 pass; clean; initial JS 122 kB gz, 3-D chunk 134 kB gz; no addresses/paths/ports in `dist/` |

## Remaining limitations
- PhotoVault is procedural until you approve a photo.
- OS-level reduced-motion was not emulated (pane limitation); touch gestures and a real phone were not tested (viewport emulation only).
- This pane throttles frames, so some screenshots were captured with the scroll-reveal fades disabled (Pause state) to avoid half-faded frames; layout is identical.
- Phase 2 portal server code (`server/`, `test/portal.test.ts`, extra deps in `package.json`) exists uncommitted from before this request; it is not wired to the homepage, not running, and untouched here.
