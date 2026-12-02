# AI Universe design system, specification v1.0 (design specification final; operational readiness is separate, see 04-OPERATIONAL-READINESS.md)

Status: **proposal for review.** Nothing here has been applied to any application. Machine-readable tokens: `tokens/aiu-tokens.css`. Visual specimen: `specimen.html` (serve with `python3 -m http.server 8863 --bind 127.0.0.1 --directory docs/design-system`, then open `http://127.0.0.1:8863/specimen.html`).

## 0. Principles
1. **One family, three registers.** *Stage* (the showcase: cinematic, petrol floor, glowing teal), *Workspace* (the tools: calm, dark Oracle teal, efficient), *Paper* (optional light reading theme). Same palette, type and shape vocabulary across all three.
2. **Light is rationed.** Teal light means focus, selection, an active edge, one 2 px activity hairline. No waves, glow, particles or gradients behind working content. Continuous cinematic motion exists only in the showcase.
3. **Depth by surface step, not shadow or glass.** canvas → panel → raised, plus a 1 px line.
4. **The content is the colour.** Photographs, maps and data carry colour; chrome recedes. Surfaces showing photographs may be neutral grey.
5. **State is never colour alone.** Every status has a glyph and a word.
6. **Adapt, don't clone.** Each app keeps its own layout archetype (§8) and its own framework. Cards are for browsable objects, not for everything.

## 1. Themes and where they apply
| Theme | Selector | Used by | Notes |
|---|---|---|---|
| **Oracle (default)** | `:root` | all six workspaces | dark teal stack; matches PhotoVault, GeoFusion, Second Brain, Hub today |
| **Stage** | `[data-surface="stage"]` | AI Universe homepage only | deeper floor `#030C10`, allowed to glow; links *into* apps hand over to Oracle |
| **Paper** | `[data-theme="paper"]` | optional: GovCon briefings and print, long-form reading | all pairs ≥ 4.8:1; an app may offer Oracle and Paper but never mixes them on one screen |
| **Neutral viewer** | `--aiu-viewer-neutral #2E2E2E` | any surface showing photographs for judgement | default in PhotoVault since Phase 4 |

## 2. Colour tokens and accessible combinations
Token names are `--aiu-*`; existing app names map to them via aliases in `aiu-tokens.css`, so an app can adopt tokens without a rewrite.

| Token | Value | Role |
|---|---|---|
| `canvas` / `panel` / `raised` / `hover` | `#011D1C` / `#012624` / `#003734` / `#0A4A46` | surface stack |
| `stage` / `stage-card` | `#030C10` / `#0B2029` | showcase only |
| `line` / `line-strong` / `line-accent` | white 9% / 18% / aqua 28% | 1 px borders |
| `text` / `text-2` / `text-3` | `#FFFFFF` / `#BBC7C6` / `#8FA09E` | headings, body, tertiary |
| `mist`, `phosphor` | `#EDFFFE`, `#FDE9FF` | brightest text; phosphor for large numerals only |
| `aqua` | `#CBFFFC` | focus ring, active, selection |
| `ice` | `#9DDDE0` | accent text and links on dark |
| `teal` | `#2F9DB6` | lines, charts, lighting; text only at ≥ 16 px |
| `teal-deep`, `violet`, `pink` | `#00827C`, `#7774BB`, `#FAD1FF` | decorative only (gradient start, illustration accent, favourite glyph) |
| `ok` / `warn` / `danger` / `info` (+ `-soft`) | `#5FD6C7` / `#E8B84A` / `#F2796F` / `#A8ECFF` | semantic; always with glyph + word |

**Contrast matrix (WCAG 2.2; AAA ≥ 7, AA ≥ 4.5, UI ≥ 3 = graphics and large text only; computed):**

| text \ surface | canvas | panel | raised | hover | stage | stage-card |
|---|---|---|---|---|---|---|
| text `#FFFFFF` | 17.6 AAA | 16.1 AAA | 13.2 AAA | 10.1 AAA | 19.7 AAA | 16.8 AAA |
| mist `#EDFFFE` | 17.0 AAA | 15.6 AAA | 12.7 AAA | 9.8 AAA | 19.1 AAA | 16.2 AAA |
| text-2 `#BBC7C6` | 10.1 AAA | 9.3 AAA | 7.6 AAA | 5.8 AA | 11.4 AAA | 9.7 AAA |
| text-3 `#8FA09E` | 6.4 AA | 5.9 AA | 4.8 AA | **3.7 UI only** | 7.2 AAA | 6.1 AA |
| aqua `#CBFFFC` | 16.1 AAA | 14.8 AAA | 12.1 AAA | 9.3 AAA | 18.1 AAA | 15.4 AAA |
| ice `#9DDDE0` | 11.6 AAA | 10.6 AAA | 8.7 AAA | 6.7 AA | 13.0 AAA | 11.1 AAA |
| ok `#5FD6C7` | 10.0 AAA | 9.1 AAA | 7.5 AAA | 5.7 AA | 11.2 AAA | 9.5 AAA |
| warn `#E8B84A` | 9.5 AAA | 8.7 AAA | 7.1 AAA | 5.5 AA | 10.7 AAA | 9.1 AAA |
| danger `#F2796F` | 6.5 AA | 5.9 AA | 4.8 AA | **3.7 UI only** | 7.3 AAA | 6.2 AA |
| info `#A8ECFF` | 13.5 AAA | 12.4 AAA | 10.1 AAA | 7.7 AAA | 15.1 AAA | 12.9 AAA |
| teal `#2F9DB6` | 5.5 AA | 5.1 AA | 4.1 UI | 3.2 UI | 6.2 AA | 5.3 AA |
| teal-deep `#00827C` | 3.8 UI | 3.4 UI | **2.8 fail** | **2.2 fail** | 4.2 UI | 3.6 UI |
| violet `#7774BB` | 4.2 UI | 3.8 UI | 3.1 UI | **2.4 fail** | 4.7 AA | 4.0 UI |

**Rules that follow from the matrix:** never put `text-3` or `danger` text on `hover`; never use `teal-deep` or `violet` for text; `teal` text only ≥ 16 px; selected rows use `raised` (text-2 and brighter only); text on gradient buttons is `#0B1F1E`.

**Paper theme pairs (computed, all ≥ 4.8:1):** ink `#0A1F1E` 14.5–17.1 · ink-2 `#34494A` 8.1–9.6 · ink-3 `#566B6A` 4.8–5.7 · accent-ink `#00695F` 5.6–6.6 · link `#0B5E8A` 6.0–7.0 · ok `#0B6B4F` 5.5–6.5 · warn `#7A5200` 5.9–6.9 · danger `#B3261E` 5.5–6.5, on canvas `#F3F7F7` / panel `#FFFFFF` / raised `#E6EEEE`.

**Gradients:** `gradient-cta` (aurora) on the *one* primary action per view; `gradient-ai` only as a 2 px hairline for AI activity. Never on surfaces, text or over photographs.

## 3. Typography
| Role | Font | Size / line / tracking | Weight | Use |
|---|---|---|---|---|
| **Display** | Space Grotesk | clamp(40, 5vw, 96) / 1.0 / −0.05em | 400 | showcase headlines; optional app landing title |
| **Interface** | Inter variable | 36 / 1.05 / −0.02em (H1) · 24 / 1.2 (H2) · 16 / 1.3 (H3) · 14 / 1.5 (UI) | 500 headings, 400 UI | titles, controls, tables |
| **Body / reading** | Inter variable | 14 / 1.5 compact · **17 / 1.65, max 68 ch** for notes and briefings | 400 | descriptions; Second Brain and GovCon reading |
| **Label** | Inter | 11–12 / 1.2 / +0.12em UPPERCASE | 500 | section labels, table headers, nav; never on sentences |
| **Metadata / data** | IBM Plex Mono | 12–13 / 1.3, tabular numerals | 400 | ids, timestamps, coordinates, counts, model names |

Weights are 400 and 500 only. Fonts are self-hosted (Space Grotesk, Inter, IBM Plex Mono are all OFL); no remote font requests. Minimum text 11 px (labels only), body ≥ 14 px. Long copy is never uppercase.

## 4. Spacing, borders, radii, surfaces
- **Grid:** 4 px; scale 4·8·12·16·20·24·32·40·48·64.
- **Density:** *compact* (default workspace): controls 32 px, rows 36 px, gutter 16. *comfortable* (reading-first, tablets): 40/44/20. *touch* (`pointer: coarse`): 44/48. Showcase uses generous spacing.
- **Radii:** 6 px controls, chips, list thumbnails · 12 px panels · 16 px cards and dialogs · 22 px stage cards (showcase only) · 0–2 px photographs. Nothing above 16 px in a workspace. No pill buttons.
- **Borders:** 1 px `line`; 1 px `line-strong` for inputs and menus; selection = 2 px aqua edge on one side or 2 px inset outline.
- **Surface hierarchy:** canvas (page) → panel (sidebars, inputs, list pane) → raised (menus, dialogs, selected rows) → hover. **No box-shadows and no backdrop blur in workspaces.** Dialog scrim `rgba(1,29,28,.8)`.

## 5. Components
**Navigation.** *Top bar* (48 px) for library-style tools (Prompt Library, PhotoVault): wordmark left, ghost links in label style, active = white + 2 px aqua underline, global search centre or right, ⌘K. *Side rail* (200–236 px) for workspaces with many areas (Hub, Second Brain, GeoFusion): icon + label, active = `raised` + 2 px aqua left edge. Phones: bottom bar or collapsing drawer; targets ≥ 44 px. A "skip to content" link is the first focusable element.

**Buttons.** Primary (aurora gradient, `#0B1F1E` uppercase 12 px, one per view), Secondary (`raised` fill, white text), Ghost, Icon (32×32, label via `aria-label` + tooltip), Destructive (ghost with `danger` text and a confirm step). Sentence case except Primary. Disabled = 45% opacity with the reason in text or a tooltip; never remove from the tab order without `aria-disabled`.

**Inputs.** 32 px (40/44 by density), `panel` fill, 1 px `line-strong`, label above in label style, helper text 12 px `text-3`, error = border `danger` + "✕" + message tied with `aria-describedby`. Placeholders are hints, not labels.

**Search.** One field per app, `/` focuses it, ⌘K opens a command palette where the app has more than ~6 areas. Results show what matched and where it came from (source chip). Empty result states say what to change.

**Dialogs.** Native `<dialog>` or Radix: focus moves in, is contained, Esc closes, focus returns to the opener; 16 px radius, `raised`, `line-strong`; title + one clear action; destructive confirm names what is lost; max width 520 px, scrolls inside on small screens.

**Tables (dense, analytical).** Header 34 px label style, sticky; rows 36 px (44 comfortable); numerals tabular, right-aligned, mono; sortable headers with `aria-sort`; row selection with checkbox + `aria-selected`; column visibility and density in a toolbar; filter bar above (chips with counts, clear all); zebra off, hover = `panel`, selected = `raised` + aqua edge; truncation with title/tooltip, never silent clipping; export action in the toolbar; keyboard: arrows move, Space selects, Enter opens, `/` filters. Cards are not used for dense data.

**Status indicators.** 22 px, 6 px radius, label style, glyph + word + semantic colour: `✓ Ready`, `● Syncing`, `△ Needs review`, `! Failed`, `○ Not configured`. AI-derived values carry a small "AI" tag and confidence; user-set values carry none. Live activity = the 2 px hairline under the nav or panel title. Provenance (cached, historical, offline) is a chip, never hidden.

**Tabs, segmented controls, chips.** Tabs: label style with 2 px aqua underline. Segmented: `panel` track, `raised` active. Filter chips: 6 px radius, count in mono, `aria-pressed`.

## 6. States
| State | Rule |
|---|---|
| **Hover** | one step up the surface ladder or text brightens; 120 ms; no lift, no glow |
| **Focus (keyboard)** | 2 px `aqua` outline, 2 px offset, on every interactive element including custom ones; never removed; Paper uses the Paper aqua |
| **Active / pressed** | 1 px translate or one step darker; no scale |
| **Selected** | 2 px aqua edge + `raised`; distinct from focus |
| **Disabled** | 45% opacity, `aria-disabled`, reason available |
| **Loading** | skeleton blocks in `raised` (static under reduced motion), `aria-busy`; inline spinner only in buttons; the 2 px hairline for global/AI activity; never a full-screen spinner for < 400 ms work |
| **Empty** | what is missing + why + one next action, dashed `line-strong` panel; no illustrations required |
| **Error** | inline `banner role="alert"` with `danger` border, "!" glyph, plain cause, a retry; keep user input; never a toast-only error |
| **Offline / stale** | provenance chip + timestamp |

## 7. Motion, reduced motion, performance
**Motion tiers.** *Stage:* continuous cinematic motion allowed on the showcase hero only, pausable, ≤ 40 fps, DPR ≤ 1.5 (1.25 phones). *Workspace:* **no ambient animation.** Allowed: 120 ms hover, 200 ms panel, 320 ms viewer open (`cubic-bezier(.2,0,0,1)`), the 2 px activity hairline while work is happening, skeleton fade. *Interaction art* (showcase cards): brief, hover/focus-driven, stops after one pass.

**Reduced motion.** `prefers-reduced-motion: reduce` removes all animation and shortens transitions to ~0; showcase shows a finished still with all content present; no intro is forced; a visible Pause control exists wherever motion persists. Controls that replay motion must not change the saved preference.

**Performance limits.** One shared animation clock per page; rAF only while something is visible and active; nothing animates off-screen or in a hidden tab; ≤ 1 continuous canvas per view (showcase) and **0 in workspaces**; no `backdrop-filter` or blur > 8 px in workspaces; no autoplay audio/video; main-thread long tasks < 50 ms on interaction; layout shift ≤ 0.1; animate `transform`/`opacity` only; images lazy with intrinsic size; budget for a workspace route: ≤ 200 kB gzipped JS before data, ≤ 30 kB CSS.

## 8. Application adaptations (same family, different layouts)
| App | Layout archetype | Distinctive components | Notes |
|---|---|---|---|
| **Personal AI Hub** | side rail + conversation pane + context column | message rows (speaker label, hairline separators, no bubbles); collapsible agent/tool steps; agent roster; **activity timeline**; approvals queue with status chips | AI hairline under the title while an agent works; weather and other widgets stay static |
| **AI PhotoVault** | top bar + contact-sheet grid + 360 px viewer panel | justified grid, selection model, ratings, publish-state chips, calendar tiles, neutral viewer | **Reference implementation.** Only token aliasing proposed |
| **Second Brain** | side rail + reading column + optional graph panel | 68 ch reading, scope chips, result list with source chips and "why this result", capture composer, connection graph (static first; a path lights on selection) | remove the continuous header orb from working screens (a static mark remains) |
| **Prompt Library** | top bar + facet sidebar + **list/detail split** | dense list rows (title, one-line description, model, tags), detail pane with highlighted `[variables]`, in-pane editor, copy icon per row, primary Copy in detail | search-first; keyboard model `/`, `j/k`, `c`, `e`, `Esc`; keeps light/dark via Oracle + Paper |
| **GovCon Intelligence** | side rail + toolbar + table/briefing views | dense tables, facet filter bar, source status table, briefing reading layout with numbered citations and a Paper print theme | confidence and source freshness always visible; synthetic fixtures for design work |
| **GeoFusion** | map full-bleed + right contextual drawer + slim rail | layers drawer with per-layer status chips, legend, provenance chips, AI trace, time/replay control, selection popover | chrome translucent only over the map, never over data; the map is the only colour |

## 9. Don'ts
No decorative waves, particles or glow behind working content · no shadows or glass in workspaces · no gradient fills on surfaces or text · no pill buttons · no colour-only status · no auto-playing motion in tools · no cards-with-captions for dense data · no tinted photographs · no new fonts or accent hues per app · no framework migration as part of adopting the system.

## 10. Adoption mechanics
1. Copy `aiu-tokens.css` into the app (vanilla: `<link>`; Next + Tailwind v4: `@import` and map to `@theme inline`). Existing names keep working via aliases.
2. Add the global focus ring and the reduced-motion block (both in the file).
3. Replace colours/radii/fonts in one pass; then components in order of usage.
4. Per-app acceptance (all six): keyboard-only pass; 4.5:1 for text and 3:1 for UI; no ambient animation in workspaces; reduced-motion verified; 390/768/1024/1440 widths without overflow; screenshots before/after.


## v0.2 draft: status (semantic) colours

Status is never carried by colour alone: every status chip, banner and badge pairs the colour with a **word** and a **glyph** (✓ ok, △ warning, ! error/danger, ⓘ info). The base `--aiu-ok/warn/danger/info` stay for fills, borders and dots; **`--aiu-*-text` is for words and glyphs**. Each text variant is verified at ≥ 4.5:1 on canvas, panel, raised and hover **and** on its own soft tint over each (the way chips and banners are actually drawn).


**Oracle (dark)**

| Token | Value | canvas | panel | raised | hover |
|---|---|---|---|---|---|
| `--aiu-ok-text` | `#72E0D2` | 11.1 / 8.3 | 10.2 / 7.5 | 8.3 / 6.1 | 6.4 / 4.8 |
| `--aiu-warn-text` | `#EDC465` | 10.6 / 8.1 | 9.7 / 7.4 | 7.9 / 6.1 | 6.1 / 4.8 |
| `--aiu-danger-text` | `#FFA29A` | 9.1 / 7.6 | 8.3 / 7.0 | 6.8 / 5.8 | 5.2 / 4.6 |
| `--aiu-info-text` | `#A8ECFF` | 13.5 / 10.0 | 12.4 / 9.0 | 10.1 / 7.4 | 7.7 / 5.8 |

(each cell: on the plain surface / on the soft tint over it)

**Paper (light)**

| Token | Value | canvas | panel | raised | hover |
|---|---|---|---|---|---|
| `--aiu-ok-text` | `#0A6449` | 6.6 / 5.7 | 7.2 / 6.1 | 6.1 / 5.3 | 5.7 / 4.9 |
| `--aiu-warn-text` | `#7A5200` | 6.4 / 5.5 | 6.9 / 6.0 | 5.9 / 5.1 | 5.5 / 4.8 |
| `--aiu-danger-text` | `#A8231B` | 6.7 / 5.6 | 7.2 / 6.1 | 6.1 / 5.2 | 5.7 / 4.9 |
| `--aiu-info-text` | `#0B5E8A` | 6.5 / 5.6 | 7.0 / 6.0 | 6.0 / 5.2 | 5.6 / 4.8 |

(each cell: on the plain surface / on the soft tint over it)

Lowest ratio in either table: **4.60:1** (limit 4.5). Pilots verify the same pairs again in the rendered apps (computed colours on real backgrounds).


### Other v0.2 draft changes (all provisional until you finalize the spec)
1. Primary actions are a **solid accent** (Oracle: Ice `#9DDDE0`, hover Aqua; Paper: Teal `#00695F`, hover `#00564E`); button labels are weight 500; the aurora gradient survives only on 2 px AI hairlines. Prompt Library, Second Brain, GeoFusion, FIH, Hub and PhotoVault now follow this.
2. `--aiu-text-3` is valid only on canvas, panel and raised; on hover fills use text-2.
3. Workspaces contain no ambient motion; presence is a static mark with text-first status.
4. Native `<dialog>` for modals and confirmations; the safe action is focused first; approving actions are never auto-focused.
5. Skip link moves focus to a `tabindex=-1` main landmark; list-first screens target the active row, falling back to the labelled region.
6. Clickable non-link rows are focusable and respond to Enter/Space; roving-focus lists use arrows/Home/End/Enter with single-letter keys opt-in.
7. Tables: sticky header, 11 px micro-label headers, tabular numerals, `scope`, focusable rows. Conversation UIs: message rows (not bubbles) with a 68 ch measure and visible source chips.
8. Theme: a saved choice wins, otherwise follow the OS; Paper is also the print theme.
9. PhotoVault rules are shared: neutral viewer `#2E2E2E` for photographs, photographs never filtered or tinted, radii 6/12/16, weights 400/500, no shadows or blur.


## v1.0: finalization (2026-10-23)

Decisions applied: A (Oracle across the family; Paper in Prompt Library and FIH; saved preference wins, else OS; no forced dark mode, no removed themes), B (static marks with meaningful text status in Second Brain and the Hub), C (shared `pipeline-core.js` made theme-neutral with classes, verified in FIH and the Hub), plus the earlier four (weight 500 labels, solid primary buttons, `--aiu-*-text` status variants, Hub 19-view coverage). All v0.2 draft items above are adopted.

This document specifies **design only**. It says nothing about whether any app is ready to be switched on; that lives in `04-OPERATIONAL-READINESS.md`.

### Documented exceptions (accepted, not hidden)
1. **Dark-only apps**: Second Brain, GeoFusion, Hub and PhotoVault have no Paper theme (decision A).
2. **`--aiu-text-3` is for non-interactive supporting text and must not sit on hover fills.** Enforced by review only; no automated test yet.
3. **PhotoVault design-system demo page** overflows horizontally at 390 px in baseline and pilot (pre-existing; demo page, not an app screen).
4. **Hub GovCon tabs** inherit FIH styling through the shared kit; checked via the Hub-to-FIH relay stub, not a live FIH connection.
5. **Screen-reader behaviour is untested** (accessibility tree and axe only).
