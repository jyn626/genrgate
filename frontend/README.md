# genrgate frontend

Vue 3 and TypeScript app for the genrgate API.

## Run it

1. Start the backend from the project root with `npm run dev`. It runs at http://localhost:3000
2. In this folder run `npm install` and `npm run dev`.

Vite sends /api requests to http://localhost:3000 by default.

## Config

Set `VITE_API_BASE_URL` to use another API address. Set `VITE_API_PROXY_TARGET` to change the dev proxy target.

## Files

1. `src/api` has the typed API client.
2. `src/types` has the response types.
3. `src/App.vue` has the artist form, taste notes, cover grid, and song previews.
4. `src/style.css` has the layout and styling.

## Build

```bash
npm run build
```

## Screenshots

Place screenshots here.
