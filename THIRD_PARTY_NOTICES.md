# Third-party notices

Direct dependencies of this repository and their licences, generated from the installed packages. Transitive dependencies carry their own licence files in `node_modules/` and the Python virtual environment.


## Personal AI Hub (`hub/`)

| Package | Version | Licence | Source |
|---|---|---|---|
| (none) | | | |

## Homepage (`homepage/`)

| Package | Version | Licence | Source |
|---|---|---|---|
| @fastify/cookie | 11.1.3 | MIT | npm |
| @fastify/rate-limit | 11.2.1 | MIT | npm |
| @fastify/static | 11.0.0 | MIT | npm |
| @fontsource-variable/inter | 5.3.0 | OFL-1.1 | npm |
| @fontsource-variable/inter-tight | 5.3.0 | OFL-1.1 | npm |
| @fontsource-variable/space-grotesk | 5.3.0 | OFL-1.1 | npm |
| @fontsource/ibm-plex-mono | 5.3.0 | OFL-1.1 | npm |
| @simplewebauthn/browser | 14.0.0 | MIT | npm |
| @simplewebauthn/server | 14.0.3 | MIT | npm |
| fastify | 5.12.7 | MIT | npm |
| gsap | 3.15.0 | Standard 'no charge' license: https://gsap.com/standard-license. | npm |
| react | 19.3.1 | MIT | npm |
| react-dom | 19.3.1 | MIT | npm |
| @types/node | 26.6.5 | MIT | npm (dev) |
| @types/react | 19.3.0 | MIT | npm (dev) |
| @types/react-dom | 19.3.0 | MIT | npm (dev) |
| @vitejs/plugin-react | 6.1.2 | MIT | npm (dev) |
| typescript | 7.0.2 | Apache-2.0 | npm (dev) |
| vite | 8.3.5 | MIT | npm (dev) |
| vitest | 5.0.5 | MIT | npm (dev) |


The Hub has no third-party runtime packages; it uses only Node.js built-ins and macOS system tools.

## Artwork and data

- Homepage artwork in `homepage/public/art/` was rendered by this project's own offline renderer (`homepage/tools/art/`).
- Geography in the homepage artwork: Natural Earth 1:110m land (public domain) via the `world-atlas` package, baked into `homepage/src/data/land110.json`.
- Fonts: Inter, Inter Tight, Space Grotesk (SIL OFL 1.1) and IBM Plex Mono (SIL OFL 1.1) via Fontsource.

