# Graphics pass report (2026-10-22)

Layout, typography, navigation, copy, card arrangement and behaviour are unchanged. Only the hero and the six project artworks were rebuilt. Before/after: `docs/screenshots/graphics-before/` and `docs/screenshots/graphics-after/` (matching 1440 desktop and 390 phone views).

## References
Reachable: all three Refero style pages (Active Theory, Amaterasu, Midjourney): their written analyses and preview thumbnails. **Not opened: the live sites behind them (activetheory.net, amaterasu.ai, midjourney.com)**, so nothing here claims to match their actual WebGL or motion. What I took from the pages: a single luminous portal with a chrome/iridescent rim against near-black, colour carried by the rendered object; teal atmospheric light with violet as the one structural accent; ASCII that visibly organises itself.

## What changed
- **Hero (WebGL).** A real torus rim with brushed-metal shading, fake environment reflections, thin-film iridescence at grazing angles and light from inside; a dark spiral-nebula interior (violet/teal only near the light) with a rayed star and an anamorphic streak; soft halo; three machined arcs and one hairline ring. The eight orbital lines are gone: two faint orbits carry the six accessible project nodes. Dust is depth-tested (the rim occludes it) plus a few large soft foreground bokeh discs for depth. Static fallback (no WebGL / loading) is a purpose-drawn SVG of the same composition.
- **Personal AI Hub (canvas).** Layered core sphere with counter-rotating shells, three tilted orbital planes at different depths, eleven agents with distinct shapes and role colours, curved links, a few bridges, travelling signals, depth-based size/brightness/blur; the light follows the pointer on hover.
- **AI PhotoVault (SVG).** Three print planes in depth (dusk with a bird, bokeh, a macro fan) over a coated lens with aperture blades and an anamorphic flare; prints shift slightly on hover. Abstract photographic language only. **No approved photograph was available**, so no real photo is used; the optional asset brief in `DESIGN_DIRECTION.md` still stands.
- **Second Brain (canvas).** Five clusters in 3-D with distinct colour, hub nodes, six emphasised bridges with travelling highlights, slow turn.
- **Prompt Library (canvas).** Scattered glyphs settle left→right into ordered prompt-like lines, `{variables}` in violet, a prompt chevron and cursor, an oversized brace in blurred and outlined depth layers.
- **GovCon (SVG).** Three layered synthetic documents with typeset-looking text, a chart, a table, a hatched redaction, a trend line, crosshair and one violet callout; the stamp says SYNTHETIC. No grey placeholder bars.
- **GeoFusion (canvas).** A sphere with terminator and limb shading, atmosphere, contour lines (land and shallow-sea levels) extracted from a procedural heightfield with marching squares and rotated every frame, a faint graticule and synthetic data arcs with pulses.
- Shared `useCanvasArt` hook: DPR-correct, draws one finished still when motion is paused, stops off-screen and in hidden tabs, reads hover/focus from the owning card.

## Checks
| Check | Result |
|---|---|
| Finished when paused | yes; all captures were taken in the paused state (still frame), including phone and laptop |
| Distinct identity per project | six different compositions, materials and palettes (see screenshots) |
| Text legibility | art stays dim only under copy (existing masks/scrims); no whole-card dimming; labels get an extra top scrim. Contrast numbers from the refinement pass still apply (scrims unchanged apart from the label row) |
| Mobile crops | hero portal and every card subject stay in the upper area at 390 px |
| Dialogs, focus, Escape, restoration | all six dialogs open/fit/close and restore focus, including rapid reopen (8 cycles) |
| Pause/Play | toggles state; paused frame renders; no CSS animation running paused; canvas loops idle |
| Performance (JS draw cost per frame, measured at typical card sizes) | Hub 0.3–0.4 ms, Second Brain 0.12–0.17, GeoFusion 0.4–0.7, Prompt 0.56–0.76; all at ≤ 30 fps and only while visible |
| Build | typecheck clean, 5/5 data tests, production build ok; initial JS 130 kB gz (was 122), 3-D chunk 136 kB gz (was 134), CSS 5.4 kB gz; no addresses/paths in `dist/` |

## Limitations
- **Not verified:** the hero's GPU cost and real frame rate (the preview pane throttles/hides rendering, so I could only measure JS draw cost for the canvases); hover lighting visually (code path exercised, not captured as a before/after); OS-level reduced motion (same state as the Pause button, which was tested); a real phone or touch input.
- PhotoVault is still procedural until you approve a photograph.
- The hero and Hub artwork use fixed seeds, so they will look identical on every visit by design.
- Phase 2 portal server code remains uncommitted and untouched.
