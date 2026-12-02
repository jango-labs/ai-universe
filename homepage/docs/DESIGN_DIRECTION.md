# Design direction

70/20/10: cinematic immersion (eclipse-like portal: void disc, rim light, violet/ice halo, spiral particles, orbital rings, pointer parallax) / editorial restraint (one large Space Grotesk headline, mono eyebrows, hairline rules) / computational (ASCII spinner and grid, procedural line art, `── 01 / Projects ──` markers).

Palette: void `#050608`, graphite `#171B25`, ivory `#EDECE8`, violet `#7774BB`, ice `#8EADBA`. Accents only for light, focus and state. Fonts self-hosted; no remote calls.

Card art (all procedural, decorative, `aria-hidden`): Hub = orchestrator with 11 orbiting agents; PhotoVault = iris/aperture + light beam + grain; Second Brain = deterministic knowledge graph; Prompt Library = live ASCII field reacting to the pointer; GovCon = redacted-text rules, contours, synthetic bars; GeoFusion = rotating-meridian globe with route arcs.

Hierarchy: 12-col bento (7/5, 5/3/4, 12), featured Hub card taller. Hover = 4 px lift, cursor-tracked light, art scale; no layout shift.

## Copy options (hero; I used #1)
1. *Intelligence, built around curiosity.* (yours)
2. *One curious mind. Many connected tools.*
3. *Where my questions become systems.*

Story and project copy is derived only from your brief and each project's own docs; no metrics, testimonials or dates were invented.

## Optional asset brief (not required)
PhotoVault hero crop: one wildlife photograph you approve, 1600×1100 JPEG/AVIF under 250 kB, placed behind the card with the existing gradient overlay; set `image` in `projects.ts`. Fallback is the procedural aperture.
