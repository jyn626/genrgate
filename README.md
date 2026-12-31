# genrgate

genrgate is a music discovery app. You pick favorite artists and it builds a taste profile from real Deezer data. It then suggests songs with previews.

## What it does

1. Searches artists, tracks, albums, and genres through the Deezer API.
2. Builds an in memory taste profile from the artists you choose.
3. Expands that taste using album genres, release eras, labels, and Deezer artist links.
4. Ranks songs in three modes: familiar, adjacent, and deep cuts.
5. Shows four album covers. Click a cover to hear a preview. Press Next for a new set.
6. Optionally adds verified metadata from MusicBrainz, Discogs, and ListenBrainz when you turn it on.

## Run locally

You need Node.js.

Start the backend from the backend folder:

`ash
cd backend
npm install
npm run dev
`

The API runs at http://localhost:3000

Start the frontend in a second terminal:

`ash
cd frontend
npm install
npm run dev
`

Open the address shown by Vite. API calls go to the backend through the dev proxy.

## Build and test

In the backend folder:

`ash
npm run typecheck
npm run build
npm test
npm run test:live
`

In the frontend folder:

`ash
npm run build
`

## Deploy to Vercel

This repo is set up as one Vercel project with two services:

1. rontend serves the Vite app from rontend/.
2. ackend serves the Express API from ackend/server.ts.

The root ercel.json routes /api/* and /health to the backend and everything else to the frontend. The frontend uses same origin /api requests, so no service binding is needed.

Deploy from the repo root with Vercel. If Vercel asks, keep the project root as the repository root.

## API

The backend has four route groups.

1. /api/deezer for Deezer search and artist data.
2. /api/discovery for genre and scene discovery.
3. /api/taste for profiles, modes, feedback, and recommendations.
4. /api/external for optional provider status, artist context, radio, and user history recommendations.

External endpoints:

1. GET /api/external/status shows provider status, authentication rules, attribution, and limitations.
2. GET /api/external/artist?deezerId=27 or GET /api/external/artist?mbid=... gives normalized external artist context with sources.
3. GET /api/external/radio/artist/:mbid gives seed artist LB radio similarities for a MusicBrainz artist ID.
4. GET /api/external/recommendations/user/:username gives user history collaborative filtering from that ListenBrainz account.
5. POST /api/taste/recommendations accepts "external": {"enabled": true} and an optional listenbrainzUser field.

The frontend has a typed client in frontend/src/api and matching response types in frontend/src/types.

## Optional external sources

All external providers are optional and off by default for taste scoring. You can set EXTERNAL_TASTE_ENABLED=true to turn on enrichment for every request.

1. MusicBrainz is free for non commercial use with a descriptive User-Agent and at most one request per second. Its core metadata is CC0. Global 503 responses can make it temporarily unavailable.
2. Discogs requires DISCOGS_TOKEN, or DISCOGS_KEY and DISCOGS_SECRET. Without credentials it stays off. It allows 60 requests per minute. Only CC0 catalogue fields are used and responses carry Data provided by Discogs with a link back.
3. ListenBrainz requires a descriptive User-Agent and at most one request per second. LISTENBRAINZ_TOKEN is optional and can relax rate limits. Public listen data is CC0.

Set MUSICBRAINZ_USER_AGENT or DISCOGS_USER_AGENT if you want a custom contact string. The default is genrgate/1.0 ( https://github.com/jyn626 ).

Matching across providers uses identifiers only. These are MusicBrainz MBIDs, Discogs published MBIDs, ISRCs, and provider published Deezer artist links. Similar names never prove identity across providers.

External signals can add at most 0.15 to a taste score. Every signal carries its source. Sparse tags, small catalogues, and community listen counts are never treated as obscurity or underground evidence. Missing metadata stays missing.

ListenBrainz user history recommendations are returned in a separate field with kind listenbrainz-user-history-cf. They are never merged into seed artist LB radio or Deezer taste scores. Seed artist radio endpoints return kind listenbrainz-seed-artist-radio.

Provider outages, missing credentials, and rate limits degrade gracefully. The Deezer engine keeps working and skipped signals are listed in the response limitations.

Requests are cached in memory for a short time and throttled per provider so the app respects each API.

## Notes

Taste profiles and feedback live in memory. They reset when the server restarts. The app uses real metadata only. Missing details are never invented.

The test suite checks contrasting taste profiles such as indie roots, hyperpop, and shoegaze. Unit tests use deterministic provider fixtures. Live tests call the real public APIs.

## Screenshots

<img width="2364" height="1298" alt="image" src="https://github.com/user-attachments/assets/5c5d5e86-8c3a-44b2-9926-6480f479b021" />


<img width="2364" height="2574" alt="image" src="https://github.com/user-attachments/assets/79bb346c-4a97-4bdd-b2fa-d846b73fa49d" />
