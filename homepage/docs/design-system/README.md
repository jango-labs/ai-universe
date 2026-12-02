# AI Universe design system (proposal v0.1)

| File | What it is |
|---|---|
| `01-DESIGN-AUDIT.md` | Read-only audit of the six applications: stack, tokens, patterns, accessibility, motion, gaps, scorecard |
| `02-DESIGN-SYSTEM.md` | Shared specification: colour (with computed contrast), type, spacing/radii/surfaces, components, states, motion and performance limits, per-app adaptations |
| `03-ROLLOUT-PLAN.md` | Proposed order, pilot scope (Prompt Library), acceptance, rollback, open decisions |
| `tokens/aiu-tokens.css` | Machine-readable tokens, themes (Oracle, Stage, Paper), density, focus, motion, and aliases for existing app token names |
| `specimen.html` | Static visual specimen of every shared pattern |

View the specimen locally: `python3 -m http.server 8863 --bind 127.0.0.1 --directory docs/design-system` then open http://127.0.0.1:8863/specimen.html.

Nothing here has been applied to any application. The audit was read-only (no app file, service, database, auth or network setting was touched).
