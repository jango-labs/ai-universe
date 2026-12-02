# Cinematic integration report (2026-10-23)

Source: the owner's handoff (`CLAUDE-INTEGRATION.md`) and `cinematic-opening-fragment.html` (read in full; rendered locally on loopback for reference). Layout, copy, navigation, CTAs and card arrangement are unchanged.

## What was built
- **Hero:** the prototype's flow field ported to a framework component (`scene/flow.ts` renderer, `scene/FlowScene.tsx` lifecycle). Same composition, colours and motion maths: layered teal filaments, travelling signals, six clusters with spokes and bridges, open editorial space. The Three.js scene, chrome portal and orbits were removed (and the `three` dependency dropped). Differences from the prototype, on purpose: clusters are *fitted* to the viewport (the prototype clipped its sixth cluster off the right edge), the stacked phone/portrait layout frames all six above the copy, Discover is replaced by the existing **Explore projects** link, Tweak/`window.openai` hooks are gone, the Replay button is a one-off that never touches the saved motion preference.
- **One shared clock** (`lib/clock.ts`): a single requestAnimationFrame loop that only runs while a subscriber is active (hero visible and playing, or a card being hovered/focused, or the closing reveal). Hero capped at 40 fps, DPR ≤ 1.5 (1.25 on phones), fewer lanes/signals on phones.
- **Six project treatments** in the same petrol/teal/ice language with controlled violet. All are finished stills at rest and move only briefly on hover/focus:
  - *Personal AI Hub:* eleven satellite lights (count verified: Hub design docs 1–10 plus Federal Agent 11) around one orchestrator, layered filaments, depth; four signals travel out and back on hover/focus.
  - *AI PhotoVault:* **no approved photograph exists** (missing asset). Temporary optical-light study: lens rings, aperture, anamorphic streak, viewfinder; the frame tightens and a light pass crosses on hover/focus. No generated "photo", no screenshots.
  - *Second Brain:* five dense clusters, six long relationships; on hover/focus one path is lit hub to hub.
  - *Prompt Library:* abstract glyph streams, roughly half aligned at rest, aligning into lines once on hover/focus. No words (no real text fragments used).
  - *GovCon Intelligence:* layered briefing sheets, contour/trace linework, one signal; synthetic geometry only, no text or numbers, no placeholder bars.
  - *GeoFusion:* **real coastlines** (Natural Earth 1:110m land, public domain, via the `world-atlas` package already on this machine, baked to `src/data/land110.json`) on a lit sphere with contours derived from the land mask; arcs between real cities are labelled synthetic here and nowhere implied as live. No status indicators.
- **Story:** still; one faint static filament between heading and text. **Closing:** one restrained wave with six distant nodes, revealed once when first seen, then still; one clear Explore projects action; footer wording unchanged ("Public showcase · Private projects stay private · No tracking").

## Verified in a real browser (1440×900, 1024×768, 768×1024, 390×844)
- No horizontal overflow at 1440, 1024, 768, 390; no clipped card text; all card titles one line. Layout shift 0 at 1024 (measured); earlier passes measured ≤ 0.043 and layout CSS is unchanged since.
- All six clusters framed and none over the copy at 1440, 1024, 768, 390 (script: node centres inside the hero, outside text boxes; one phone case was found and fixed).
- Cluster mapping: Hub, PhotoVault, Second Brain, Prompt Library, GovCon, GeoFusion → their own cards (all six hrefs resolve). Real Tab key: Story → nodes in order, focused node shows its name in the hero label, Enter navigates to the card. Primary CTA → `#projects`; secondary → `#story`.
- Dialogs: all six open, fit the viewport, close button, focus returns to the opener, rapid reopen ×8, at 1440.
- Pause/Play: toggles the saved preference; paused hero and cards are stills. Replay: one-off intro, preference untouched (captured as frames).
- Idle work (rAF callbacks per 1.5 s): gallery at rest ≈ 35 (page-level GSAP/observers; canvases idle), hovering a card ≈ 270, hero paused ≈ 8, hero playing ≈ 270, footer ≈ 4.
- Contrast (computed, including worst-case artwork behind text): body 12.5, muted 7.9, eyebrow 10.6, accent 13.0, text over brightest hero glow 7.9, card blurb 13.2, tagline 8.0, card label 8.4, badge 9.4, dialog 11.0 (all ≥ 4.5:1).
- Build: typecheck clean, 5/5 data tests, production bundle one JS file 150 kB gzip (previous: 130 + 136 for the lazy 3-D chunk), CSS 5.8 kB gzip; no addresses, paths or ports in `dist/`.

## Not verified / limitations
- **GPU cost and real frame rate:** the preview pane throttles rendering; only JS/rAF behaviour was measured. No profile on a real phone or low-power device.
- **Hover visuals in motion mode** were exercised with synthetic pointer events and captured in the settled state; the in-between animation frames for cards were not captured. Hover with a real mouse was not performed.
- **OS reduced-motion** could not be emulated here; it feeds the same state as the Pause button (tested). Reduced-motion users see the finished still immediately with all six clusters.
- Keyboard focus ring on the constellation nodes is the dot + hero label; the node's own name bubble did not show in the keyboard screenshot (the hero label does), so treat that bubble as unverified for keyboard focus.
- PhotoVault remains a placeholder until you provide an approved photograph (it would replace `PhotoArt.tsx`).
- A short motion *recording* was not possible in this pane; three timed frames of the replay are included instead.
- Phase 2 (private portal) code is still uncommitted and untouched; `package.json` now also lists its server dependencies.
