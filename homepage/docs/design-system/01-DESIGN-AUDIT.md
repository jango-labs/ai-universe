# Design audit of the six applications (read-only)

Date: 2026-10-23. Method: source and stylesheet review of each application, plus one viewport screenshot of each app's landing or sign-in screen at 1440×900. Nothing was clicked beyond navigation, no credentials were entered, no data views were opened, and no application file, service, database, auth setting or network exposure was changed. Screenshots were used for analysis only and are not stored in this repository. Counts below come from `grep` over each app's UI source (CSS, TSX/TS/JS/HTML, excluding `node_modules` and build output).

## 1. Summary

**The estate is already two families, not six.**

| Family | Apps | What they share |
|---|---|---|
| **Oracle / Auros teal (dark)** | AI PhotoVault, GeoFusion, Second Brain ("The Oracle"), Personal AI Hub (via an override layer) | `#011D1C / #012624 / #003734` surface stack, `#CBFFFC` aqua focus, 6/16 px radii, aurora gradient on the primary action, semantic ok/warn/danger |
| **Blue "glass"/utility** | Prompt Library, Federal Intelligence Hub (GovCon) | Light-first blue UIs with their own tokens; Prompt Library uses glass panels and background blobs, FIH uses a plain slate-blue admin look |

So the job is convergence and calm, not a ground-up redesign: take the shipped Oracle teal as the workspace base, give the two outliers the same family, and keep the cinematic showcase language (petrol floor, teal light, Space Grotesk display) for the homepage only.

**Headline findings**
1. **PhotoVault already contains a mature design system** (`docs/DESIGN_SYSTEM.md`, `src/styles/tokens.css`, `src/ui/*`, a live `/design-system` page). It should be the reference for workspace behaviour; the shared spec adopts its tokens, radii, density and rules rather than competing with them.
2. **Tokens are duplicated four times** (PhotoVault, GeoFusion, Second Brain, Hub each declare the same hex values under different names: `--abyss-0/--abyss`, `--text-2/--silver`, `--text-3/--quiet`).
3. **Accessibility is uneven.** Keyboard focus styling: PhotoVault 24 `focus-visible` rules, Second Brain 6, Hub 2, GeoFusion 1, **Prompt Library 0, FIH 0**. `prefers-reduced-motion`: PhotoVault 9, Second Brain 2, Hub 3, GeoFusion 1, **Prompt Library 0, FIH 0**. ARIA attributes: PhotoVault 252, GeoFusion 163, Hub 51, Second Brain 47, FIH 13, Prompt Library 8.
4. **Calm-workspace conflicts to remove:** Hub carries ~30 KB of legacy light "iOS glass" CSS (32 `backdrop-filter` rules, orbs, blobs) neutralised by a 9 KB override file; Prompt Library uses glass panels and decorative background blobs; Second Brain runs a continuous `requestAnimationFrame` orb in its working header (`OracleOrb.tsx`). None of this belongs behind working content.
5. **Dense analytical tables have no shared pattern.** FIH (the app that needs them most) has ad-hoc tables; PhotoVault's calendar and GeoFusion's result tables each solve it separately.
6. **Frameworks differ and should stay different:** vanilla JS (Hub, FIH), Next 16 (Second Brain, Prompt Library, GeoFusion), React + Vite + Radix (PhotoVault). A token file plus a written spec works for all; a shared component library would not.

## 2. Per-application audit

### 2.1 Personal AI Hub (conversation and agent activity)
- **Stack:** vanilla JS single page, 19 view modules (`activity, agents, approvals, calendar, chat, health, home, house, intel, knowledge, meals, money, paperwork, photography, purchases, settings, setup, travel, trip`), `app.css` (30 KB) + `oracle.css` (9 KB).
- **Look:** sign-in screen is deep teal with the aurora-gradient primary button and a small constellation mark. Inside, `oracle.css` re-skins a light blue glass base (`--glass*`, `--orb-*`, `--blur`) with `backdrop-filter: none !important`, flat teal surfaces, uppercase tracked nav, 16 px cards, 6 px controls.
- **Fonts:** "Matter" then "DM Sans", Inter, system.
- **Strengths:** consistent vocabulary (pills with glyphs ✓ △ !, banners, approvals queue), glyph-plus-word status, human tone.
- **Gaps:** override-layering debt (two design languages in two files); only 2 `focus-visible` rules and 3 reduced-motion rules for 19 views; 24 animation references including weather widgets (`wx-spin`, `wx-glow`, `wx-drift`) and `breathe`; no `role=` attributes; conversation UI is "chat" first, but agent activity, approvals and audit are separate list screens without a shared timeline pattern.
- **Adaptation:** conversation as full-width message rows (not bubbles), collapsible agent/tool steps (the GeoFusion trace pattern), an activity timeline and an approvals queue using shared status chips.

### 2.2 AI PhotoVault (photography and curation)
- **Stack:** React + Vite, Radix (dialog, dropdown, tabs, tooltip), TanStack Query + Virtual, React Router, Tailwind v4 `@theme`, Inter variable; `src/ui` has 24 components (Button, Dialog, Dropdown, Tabs, SidePanel, PhotoGrid, PhotoViewer, StarRating, Thumbnail, status, feedback, typography).
- **Look:** sign-in is deep teal, very large "Sign in" in light weight, tracked uppercase micro-labels, aqua focus ring on the field, gradient button (disabled state shown).
- **Strengths (the reference):** no shadows or glass; depth by surface step plus 1 px line; photograph stays the only colourful thing; 6/12/16 px shape vocabulary; 32 px compact controls (44 px on touch); contact-sheet grid with 0–2 px radius; optional neutral viewer surface (`#2E2E2E`) so teal never biases colour judgement; AI states as a 2 px hairline plus an "AI" tag and confidence meter; Instagram state chips; written don'ts; 252 ARIA attributes, 24 `focus-visible`, 9 reduced-motion rules; a live design-system page.
- **Gaps:** its doc is project-scoped ("Auros-derived"); the neutral-viewer decision (default became neutral in Phase 4) should be lifted into the shared spec as a rule for any surface showing photographs; display font is Inter, not the showcase's Space Grotesk (fine: display is showcase-only).
- **Adaptation:** none structural. It is the source of truth for density, grid, selection, ratings, calendar tiles and the viewer. Only token renaming (aliases already provided) is proposed.

### 2.3 Second Brain / "The Oracle" (reading, search, connected knowledge)
- **Stack:** Next 16 PWA (`src/app` routes: Ask, Today, Review, Capture, Projects, Timeline, Collection, Sources, Health), `globals.css` 16 KB, no Tailwind, 5 components (`Nav, OracleOrb, Presence, RegisterSW, ui`).
- **Look:** left rail with icon + uppercase label (active row has an aqua left edge), page title next to a small particle-orb mark, tabbed scope chips (BRAIN · EMAIL · PHOTOS · WEB · EVERYTHING), a "Temporary chat" toggle, a specialist selector, a bottom composer with the gradient "ASK" button. Teal Oracle tokens with `--ok/--warn/--bad/--info` (+ soft backgrounds) and `--focus: #cbfffc`.
- **Strengths:** calm layout, honest empty state ("I only answer from what is in your Second Brain…"), provenance language, scope controls, PWA shell, 47 ARIA attributes, reduced-motion handled in two places.
- **Gaps:** the working header contains a continuously animated orb (rAF loop); tertiary text (`--quiet` on `--kelp`) is 4.8:1, acceptable but near the floor; 6 `focus-visible` rules; no reading-layout rules (measure, line height) documented; connected-knowledge views need a calm graph panel (static first, interaction on demand).
- **Adaptation:** reading measure 68 ch at 17/1.65, results with source chips and a visible "why this result", scope chips as the shared segmented control, graph as a side panel with a single illuminated path on selection.

### 2.4 Prompt Library (discovery, writing, editing)
- **Stack:** Next 16 + Tailwind v4, a local data layer (`lib/db` with migrations and seed; not inspected further), `components/ui.tsx` (38 lines: `btn`, `btnPrimary`, `btnDanger`, `input`, `Modal`, `Star`, `ModelBadge`), 4 feature components (`Library, PromptCard, PromptDetail, PromptForm`, ImportDialog); one `e2e.mjs`.
- **Look:** light blue glass: blurred translucent panels over soft colour blobs, 245 prompts in a uniform 3-column card grid, left sidebar (Library / Categories with counts / Recommended model), top search with ⌘K hint, solid blue "Copy Prompt" button on every card, tag pills, a theme toggle.
- **Strengths:** search-first layout, category and model facets with counts, copy-as-primary-action, import/export, a working light/dark toggle.
- **Gaps (largest in the estate):** **0 focus-visible rules, 0 reduced-motion rules, 8 ARIA attributes**; relies on browser default focus; muted text is **4.5:1 on the light background and drops below that over the blobs/glass**; 4 `backdrop-filter` uses; every prompt is the same card with the same loud button, so nothing is scannable; no distinct writing/editing state (form is a modal); nothing shows variables or placeholders such as `[OBJECT]`, though the content is full of them; blue accent is unrelated to the family.
- **Adaptation:** list + detail split instead of a wall of cards; selected row shows full prompt with variables highlighted; editor in-pane (not modal) with live variable detection; copy as a per-row icon, primary only in detail; facets as the shared filter chips; keyboard model (`/` search, `j/k`, `c` copy, `e` edit, `Esc`).

### 2.4a Federal Intelligence Hub / GovCon (briefings, sources, filters, dense tables)
- **Stack:** vanilla ES modules (11 views: `overview, feed, briefings, entities, market, pipeline, sources, watchlists, ask, settings` + core), 672 lines of JS, 8.6 KB of CSS, no framework. Password sign-in (scrypt, 12 h session).
- **Look:** plain slate-blue admin: light default, dark via `prefers-color-scheme`, `--accent #0b4f6c`, 10 px cards with a faint shadow, 999 px chips, 7 px buttons, tabs with a 2 px underline. Sign-in is a small white card on a pale ground.
- **Strengths:** small and fast; semantic colour variables with soft backgrounds via `color-mix`; chips for status; tables exist in 7+ places; both themes work.
- **Gaps:** **0 focus-visible, 0 reduced-motion, 13 ARIA**; no sticky headers, density control, column behaviour or table toolbar; chips mix colour with text but not glyphs; `--ok` text on the chip background is 4.6:1 (near the floor); light-default is out of family and printing/reading is not designed; no filter-bar pattern, so filters live in each view differently.
- **Adaptation:** adopt Oracle teal dark as the default with the shared Paper theme for reading/printing briefings; one table component spec (below); a facet/filter bar; briefing reading layout with numbered source citations; sign-in matches the other apps.

### 2.5 GeoFusion (map, layers, contextual controls)
- **Stack:** Next 16 + Tailwind v4, maplibre-gl, lucide-react, Inter variable; 20 components (`Shell, DomainWorkspace, LiveMap, MapView, MapTools, NowcoastPanel, FlightPanel, AiTrace, Graph, Replay, ResultWorkspace, Tour, ui, icons…`).
- **Look:** teal Oracle tokens copied from PhotoVault, 236 px side rail, a header strip with provenance chips (mode, data freshness, local model), a "Ask a question of the map" hero input with the gradient Ask button, scenario cards in a 2-column grid, a first-run "Quick tour" dialog.
- **Strengths:** map-first workspaces, right-hand contextual panel (`--panel-w: 440px`), provenance and "cached/historical" labelling, AI execution trace, 163 ARIA attributes, reduced-motion rule, responsive collapse of the panel under the map.
- **Gaps:** only 1 `focus-visible` rule (global); landing screen is a card grid that competes with the map (the map is the product, but the first screen is cards); status text sits in a very small mono strip; layer controls and legends are not specified as a shared pattern.
- **Adaptation:** map full-bleed with chrome that recedes (translucent only over the map, never over data tables), layers in a right drawer with per-layer status chips, contextual controls appear at the selection, legends and provenance as chips.

## 3. Cross-cutting scorecard

| | Hub | PhotoVault | Second Brain | Prompt Library | GovCon (FIH) | GeoFusion |
|---|---|---|---|---|---|---|
| Teal family | override | **source** | yes | **no (blue glass)** | **no (slate-blue)** | yes |
| Theme | dark (light base underneath) | dark (+neutral viewer) | dark | light + dark | light + dark by OS | dark |
| Display / UI font | Matter / DM Sans | Inter | Matter / DM Sans | system | system | Inter |
| Focus-visible rules | 2 | 24 | 6 | **0** | **0** | 1 |
| Reduced-motion rules | 3 | 9 | 2 | **0** | **0** | 1 |
| ARIA attributes | 51 | 252 | 47 | 8 | 13 | 163 |
| Decorative motion in working UI | weather widgets, breathe | hairline only | **orb (rAF)** | none | none | map only |
| Glass / blur in working UI | neutralised, still shipped | none | none | **yes** | none | none |
| Dense-table pattern | ad hoc | calendar/grid | none | none | **ad hoc, needed** | result tables |
| Written design doc | none | **yes** | none | none | none | copied from PV |

## 4. Contrast spot-checks on existing tokens
Computed WCAG ratios: Prompt Library light muted `#5a6d92` on `#e8f0fc` **4.5**; on its glass panel 4.9; dark muted on dark 7.6. FIH light muted `#5b6877` on `#f3f6f9` 5.2; chip "ok" text on chip 4.6; dark muted 7.3. Hub/Second Brain quiet `#8fa3a2` on `#012624` 6.1; silver on raised 7.6. PhotoVault text-3 `#8FA09E` on canvas 6.4; its teal `#00827C` is 3.8 and correctly decorative-only. No existing text colour fails 4.5:1 on its own surface, but Prompt Library's light theme sits exactly on the limit and its blobs/glass push regions below it.

## 5. Risks and constraints for any rollout
- Hub: 19 views and vanilla JS: re-skinning must be token-level first, not a rewrite.
- FIH: authenticated, holds real data: design work needs fixture data, not live views.
- Second Brain: PWA with a service worker: cache versioning on CSS changes.
- Prompt Library: tailnet-identity only, no per-app login (existing design): unchanged by a visual pilot.
- PhotoVault: the neutral viewer rule is non-negotiable for colour judgement.
- No shared build: tokens must work as a plain CSS file in all stacks.
