# genrgate

genrgate is a music discovery app. You pick favorite artists and it builds a taste profile from real Deezer data. It then suggests songs with previews.

## What it does

1. Searches artists, tracks, albums, and genres through the Deezer API.
2. Builds an in memory taste profile from the artists you choose.
3. Expands that taste using album genres, release eras, labels, and Deezer artist links.
4. Ranks songs in three modes: familiar, adjacent, and deep cuts.
5. Shows four album covers. Click a cover to hear a preview. Press Next for a new set.

## Run it

You need Node.js.

Start the backend from the project root:

```bash
npm install
npm run dev
```

The API runs at http://localhost:3000

Start the frontend in a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open the address shown by Vite. API calls go to the backend through the dev proxy.

## Build and test

In the project root:

```bash
npm run typecheck
npm run build
npm test
npm run test:live
```

In the frontend folder:

```bash
npm run build
```

## API

The backend has three route groups.

1. /api/deezer for Deezer search and artist data.
2. /api/discovery for genre and scene discovery.
3. /api/taste for profiles, modes, feedback, and recommendations.

The frontend has a typed client in frontend/src/api and matching response types in frontend/src/types.

## Notes

Taste profiles and feedback live in memory. They reset when the server restarts. The app uses real Deezer metadata only. Missing details are never invented.

## Screenshots

<img width="2364" height="1298" alt="image" src="https://github.com/user-attachments/assets/5c5d5e86-8c3a-44b2-9926-6480f479b021" />


<img width="2364" height="2574" alt="image" src="https://github.com/user-attachments/assets/79bb346c-4a97-4bdd-b2fa-d846b73fa49d" />


