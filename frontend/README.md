# Frontend (Vue 3 + TypeScript)

Minimal API integration layer for the existing backend (`/api/deezer/*`, `/api/discovery/*`, `/api/taste/*`).

## Run

1. Start the backend from the repo root:
   ```bash
   npm run dev
   ```
   (default: `http://localhost:3000`)

2. Start the frontend:
   ```bash
   cd frontend
   npm install
   npm run dev
   ```

Vite proxies `/api` to `http://localhost:3000` by default (see `vite.config.ts`).

## Configuration

- `VITE_API_BASE_URL` (optional): API base URL. Leave empty for same-origin / Vite proxy. Set it for a separately hosted backend (e.g. `https://api.example.com`).
- `VITE_API_PROXY_TARGET` (optional): Vite dev proxy target for `/api`.

Copy `.env.example` to `.env` if needed.

## Structure

- `src/types/` - TypeScript interfaces mirroring actual backend response shapes.
- `src/api/` - typed API client (`http.ts` base + endpoint modules + `index.ts` barrel).
- `src/App.vue` - small demo view using the API client (search, build profile, recommendations, modes, feedback).
