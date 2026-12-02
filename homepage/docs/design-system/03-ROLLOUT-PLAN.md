# Proposed rollout order (no implementation until you approve a pilot)

## Recommendation
**Pilot: Prompt Library.** Discovery found no concrete reason to choose otherwise. In fact it strengthens the case.

| Why Prompt Library first | Evidence from the audit |
|---|---|
| Furthest from the family | blue glass + background blobs; the only workspace with decorative blur *and* no teal |
| Largest accessibility gap | 0 `focus-visible`, 0 reduced-motion, 8 ARIA attributes; light-theme muted text exactly at 4.5:1 and lower over blobs |
| Small, self-contained surface | ~200 lines of feature components + 38-line `ui.tsx`; Next 16 + Tailwind v4 (tokens map cleanly to `@theme inline`) |
| Low blast radius | visual layer only; no auth change (tailnet identity), data layer untouched; a git repo (branchable); has an `e2e.mjs` smoke script |
| Exercises the hardest new patterns early | list/detail split, in-pane editor, search-first, facet chips, empty/error/loading, dialogs, theme pair (Oracle + Paper), keyboard model |
| High everyday use | 245 prompts, used daily, so regressions would be noticed and value is felt |

Counter-considerations checked and rejected: *FIH needs the table system most* (true, but it is authenticated, holds real data and needs fixtures; it benefits from Prompt Library proving tokens, focus and states first). *Hub is the most visible* (but 19 views, vanilla JS, no git history: a poor first candidate). *Next 16 breaking changes* (`AGENTS.md` instructs reading `node_modules/next/dist/docs` before coding: a pilot task, not a blocker).

## Order
| # | Step | Size | Risk | What it proves / delivers | Notes |
|---|---|---|---|---|---|
| 0 | **Foundation** (this deliverable): tokens, specimen, spec, audit | done | none | one reviewable source of truth | needs your approval of v0.1 |
| 1 | **Prompt Library** pilot | M | low | tokens in Tailwind v4, focus/reduced-motion baseline, list/detail, editor, states, Paper theme | branch in its git repo; fixtures for screenshots |
| 2 | **Second Brain** | S–M | low | reading layout (68 ch), scope chips, source-chip results, graph panel; removes the continuous header orb | PWA: bump service-worker cache version when CSS changes |
| 3 | **GeoFusion** | S–M | low | map-first chrome, layers drawer, legends/provenance chips, focus ring; first screen stops competing with the map | I own this codebase; copy of PhotoVault tokens becomes aliases |
| 4 | **Federal Intelligence Hub (GovCon)** | M–L | medium | the table system, filter bar, source status, briefing reading + Paper/print; sign-in in family | authenticated, real data: design against synthetic fixtures only |
| 5 | **Personal AI Hub** | L | medium–high | message rows, activity timeline, approvals; delete the legacy glass layer after token swap | **not under git**: take a full backup/copy first; migrate view by view, tokens first |
| 6 | **AI PhotoVault** | S | low | alias tokens to `--aiu-*`; lift its rules into the shared spec; stays the reference | do last so its mature system is not destabilised |

Showcase (this repo) already follows the Stage register; its links into apps open each app's own sign-in/boundary and are not changed by this plan.

## What the pilot would include (and not)
**In scope:** `aiu-tokens.css` import and `@theme` mapping; global focus ring; reduced-motion block; app shell (top bar, ⌘K/`/` search); list + detail layout; in-pane editor with variable highlighting; facet chips with counts; copy actions; dialogs (import, delete) per spec; empty, loading, error states; Oracle and Paper themes with the existing toggle; keyboard model; responsive 390/768/1024/1440; before/after screenshots using fixture prompts.
**Out of scope:** database schema or data, API routes, import/export logic, auth/identity, Tailscale Serve, the port, any other app, new dependencies unless unavoidable (none expected).

## Pilot acceptance criteria
- Keyboard-only walkthrough of search → open → copy → edit → save → delete-confirm works, focus ring visible everywhere, focus returns correctly from dialogs.
- Text ≥ 4.5:1 and UI ≥ 3:1 in both themes (computed, not eyeballed); no ambient animation; reduced-motion verified.
- No horizontal overflow at 390/768/1024/1440; layout shift ≤ 0.1; route JS ≤ budget; no `backdrop-filter`.
- Existing behaviour unchanged: counts, favourites, import/export, search results identical on the same data (compare against a snapshot).
- `npm run build`, lint and the e2e smoke pass; screenshots before/after supplied; limitations listed.

## Rollback and safeguards
Work on a branch; the shipped app stays on `main` until you approve. Tokens are additive (aliases), so reverting the stylesheet import restores the old look. For apps without git (Hub) take a full dated copy before any edit. No migrations, so no data rollback needed. Each step ends with a stop-for-review.

## Decisions I need from you
1. Approve token set v0.1 (especially: workspace canvas stays `#011D1C`; Stage floor stays `#030C10`; Inter for UI; Plex Mono for metadata).
2. Prompt Library theme: ship **Oracle dark by default with Paper available** (keeps the light option), or dark only?
3. Do you want the Second Brain header orb kept as a static mark (recommended) or removed?
4. Confirm the pilot may use **fixture prompts** for screenshots (so none of your 245 real prompts appear in docs).
