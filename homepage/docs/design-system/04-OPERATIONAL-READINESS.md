# Operational readiness (separate from the design specification)

Status 2026-10-23, end of day. All six design pilots are **active** on this Mac. "Active" means deployed and answering; it is not the same as "verified signed in".

## What is active
| App | Active version | Rollback |
|---|---|---|
| GeoFusion | `main` b2ceb8b | tag `pre-design-activation`; backup in `activation-backups/geofusion-*` |
| Prompt Library | pilot branch, fast-forwarded | `data/prompts.db` snapshot + previous build in `PersonalAI/backups/prompt-library-pre-pilot-*`; `APPLY_AND_ROLLBACK.md` |
| Second Brain UI | pilot, fast-forwarded | tag `pre-design-activation`; previous `.next` in `activation-backups/second-brain-*` |
| FIH | pilot (web only), fast-forwarded | tag `pre-design-activation`; dump in `~/FedIntelState/backups`; `web/` copy in `activation-backups/fih-web-pre-*` |
| Personal AI Hub | new `ui/` | `PersonalAIHub/ui.pre-design-activation`; tar in `activation-backups/personal-ai-hub-*.tar` |
| PhotoVault | release-14 (tag `release-14`, 82ee77f) | `JANGOPHOTO_REPO` back to release-13 via `~/JangoPhotoState/agent-backups/com.jango.photo.api.plist.release13.bak` |
| Gateway | `ai-universe` `/portal`, launchd `com.jango.aiuniverse.portal`, tailnet-only Serve :8861 | `tailscale serve --https=8861 off`; prior Serve config in `activation-backups/tailscale-serve-before.json` |

## Verified, and how
- Deployed and answering over loopback and the tailnet name from **this Mac**: all seven above (HTTP 200 at their addresses).
- Unauthenticated boundary: gateway private endpoints 401, foreign Host 421, wrong Origin 403; PhotoVault library 401; FIH and Hub APIs 401; no private address in any public file under `dist/`.
- Data: Prompt Library export identical (245); GeoFusion row counts identical; FIH 1558 devs/49 docs/10 briefings; PhotoVault 195 photographs, 195 versions, 171 species rows, 390 analyses and embeddings identical across a release-13 dump and a release-14 dump (read from the app's own backup verification, not from the signed-in UI).
- Homepage "Owner portal" link, full path **on isolated test instances on this Mac**: homepage → footer link → gateway sign-in (throwaway test owner) → six cards → each "Open app" opens a new tab at the intended destination → reload keeps the session → sign out. Works on the loopback homepage (:8860, API forwarded to the portal) and on the gateway origin (:8861). Unauthenticated behaviour was re-checked on the real instances.

## NOT verified (do not treat as done)
1. **Signed-in gateway on the real instance**, and all six launches from it. Login log lines and 200 responses are not a signed-in check.
2. **Hub signed-in views and GovCon inside the Hub** (needs a paired device). The Hub backend's own status was ok; that is not the UI.
3. **FIH signed-in views** (standalone app has no tailnet route by design).
4. **PhotoVault signed-in pages** and the library count shown by the UI.
5. **Any check from a second device.** Everything above ran on the development Mac.
6. **Screen reader**: untested.
7. Hub and FIH server test suites were not run beyond FIH's 181 tests; the Hub's own suite was not run.

## Known gaps and limits
- **PhotoVault backups are local only since 2026-10-21 22:20Z.** The NAS (192.0.2.10) answers ping slowly but SMB 445 and 9999 are closed. 17 of 27 local dumps are confirmed on the NAS; the newest dumps, including the one taken after the release-14 switch, are not. Local disk is 94% used (26 GiB free). No credentials or network settings were changed. Retried at end of day; see the log.
- GovCon's standalone tailnet route (:8790) was removed on purpose on 2026-10-15; the gateway opens it through the Hub (`/#/govcon`).
- The portal serves its asset list from startup: after rebuilding `ai-universe`, restart `com.jango.aiuniverse.portal` (a restart signs the owner out).
- Prompt Library and GeoFusion have no sign-in of their own (tailnet access only).
- Gateway sign-in is password only until a passkey is added from the account page.
