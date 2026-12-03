# Model Vault — AGENTS.md

Zero-build GLB viewer. three.js and decoders are vendored in `vendor/three/`; importmap in `index.html`.

## Commands

- `npm start` / `npm run dev` — `node server.js`, static server on **port 3000** (`PORT=5174 npm start` to override). README wrongly says 5173.
- `npm run lint` / `npm run build` — `node --check` syntax checks on `server.js` + `src/*.js` only. No ESLint, no TypeScript.
- `npm run thumbs` — regenerates `thumbs/*.webp` via Playwright Chromium. Requires the server running first (`npm start`) and `npx playwright install chromium` once. `BASE_URL` overrides `http://localhost:3000`.

## Models (important)

- GLBs live in `models/` subdirectories (`animals/`, `npc/`, `old/`, `player/`, `props/`, `vehicles/`), **not** the repo root. `src/models.js` entries reference them as `models/old/foo.glb`, etc.
- `src/models.js` is **generated** by `scripts/generate-models.mjs` from the files on disk. Do not hand-edit it for adds/removes; re-run `node scripts/generate-models.mjs` after changing `models/`. Metadata (name/category/tag/bytes/clips/compression/source) is preserved by basename match.
- `server.js` serves any path under repo root with `model/gltf-binary` for `.glb`. GLBs cannot load over `file://` — a server is required.

## Thumbnails

- `thumbs/` holds pre-rendered `.webp` thumbnails keyed by model basename. New models lack thumbnails and fall back to letter initials.
- Regenerate: `npm start` (terminal 1), then `npm run thumbs` (terminal 2). Needs Playwright Chromium; falls back to cached build or `CHROME_PATH`.

## Layout

- `index.html` — app shell + importmap (`three`, `three/addons/` → `vendor/three/`).
- `src/main.js` — viewer engine (loaders, framing, animations, UI). Entry point: loads models via `entry.file` from `src/models.js`.
- `src/models.js` — generated asset manifest + `categories`.
- `server.js` — zero-dependency static server.
- `scripts/render-thumbs.mjs` — headless thumbnail generator (note: package.json `thumbs` script points here? actually `render-thumbs.mjs`; `generate-models.mjs` is the manifest generator).
- `vendor/three/` — three.js r187 + Draco WASM + Meshopt decoder (vendored, no CDN at runtime).

## Gotchas

- `server.js` default port is 3000, not 5173.
- `npm run lint` is only a syntax check; it will not catch logic errors.
- `models/` paths must start with `models/`; root-level references 404.
- Dropped `.glb` files are loaded via object URLs, tagged `Local`, never written to the repo.
