# Mercury design pass

Changes are uncommitted in the Codex worktree only. No deployment, live checkout edits, gateway restarts, server/authentication changes, or private data access.

- Exact supplied mockup saved in docs/reference/mockups/mercury-in-motion.png.
- Hero: neutral reflective environment with dark flags, crisp softbox bands, restrained violet/cyan reflections and smaller studio ribbons; more pronounced folds/openings. Larger desktop sculpture stays in the right visual column with slow drift. Mobile physics retained.
- Portal sign-in: near-black canvas, Inter/Inter Tight typography, gradient heading, pill buttons and decorative static WebGL chrome. Existing authentication handlers untouched.
- Launcher: matching palette/type and chrome thumbnails for the five showcase apps; GovCon keeps its existing icon. Availability, app links, details and account behavior retained.

Validation: typecheck, all 20 tests, scratch production build and diff whitespace checks pass. Interactive desktop and 390px mobile checks; synthetic password sign-in/sign-out, Access details and Account checked. Passkey registration/removal, real devices and Safari not exercised.

Remaining: suite videos/posters and hero fallback still have the old lighting. Offline re-render attempted but Chromium could not launch because the macOS sandbox denied MachPortRendezvous registration. Run the existing renderer outside that restriction before final visual sign-off. The live hero is closer in contrast but does not reproduce the reference's complex edge-attached sculpture exactly.

Local preview: http://127.0.0.1:8870/ and /portal, proxy only to synthetic backend at 8869. Do not substitute the live backend for design testing.
