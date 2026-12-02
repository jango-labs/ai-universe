# Final polish pass (2026-10-23)

1. **Hero legibility for projectors.** `emphasis` option in `scene/flow.ts`: about one lane in seven gets a halo pass and a heavier stroke (every 21st the heaviest) and every fifth traveling signal gets a larger, brighter head with a small glow. The other lanes, the background and the copy are unchanged; the closing wave uses a much lower emphasis.
2. **Card spacing.** Minimum heights reduced about 14%: standard 410 → 352, featured 520 → 452, wide 360 → 318; tablet featured 460 → 400; phone 400 → 372. The 7/5, 7/5, 5/7 hierarchy and the taller featured Hub card are preserved. Measured: no clipped text and no content outside any card at 390, 768, 1024 and 1440.
3. **PhotoVault stays explicitly temporary.** `artNote` in `projects.ts` (tested), a visible "Temporary illustration" tag on the card (top-left on narrow cards, bottom-right on wide), and a dashed note in the dialog: "Temporary illustration. A photograph will replace it once approved." No photo library access; no image added.
4. **Validated:** typecheck, 6/6 data tests, production build; overflow/clipping/overlap checks at 1440, 1024, 768, 390 (tag never overlaps the action, status or title).

Limitations: GPU cost and real frame rate are unmeasured in the preview pane; the heavier key filaments are strong on a dark laptop panel, so the amount is a single constant (`emphasis`) if you want it lighter or stronger after seeing it on the projector; hover/keyboard name-bubble behaviours noted in the earlier report still stand.
