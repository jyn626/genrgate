<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ApiError, getErrorMessage } from './api/http';
import { searchArtists, searchTracks, listGenres } from './api/deezer';
import { getTasteModes, createTasteProfile, getTasteRecommendations, submitTasteFeedback } from './api/taste';
import type { DeezerArtist, DeezerGenre, DeezerTrack } from './types/deezer';
import type { TasteMode, TasteProfileSummary, TasteRecommendationResult } from './types/taste';

type SearchKind = 'artists' | 'tracks' | 'genres';

const searchKind = ref<SearchKind>('artists');
const query = ref('');
const searchLoading = ref(false);
const searchError = ref<string | null>(null);
const artistResults = ref<DeezerArtist[]>([]);
const trackResults = ref<DeezerTrack[]>([]);
const genreResults = ref<DeezerGenre[]>([]);

const selectedArtists = ref<DeezerArtist[]>([]);
const selectedTracks = ref<DeezerTrack[]>([]);
const selectedGenres = ref<DeezerGenre[]>([]);

const modes = ref<TasteMode[]>(['familiar', 'adjacent', 'deep-cuts']);
const mode = ref<TasteMode>('familiar');
const limit = ref(10);
const includeTracks = ref(true);
const modesLoading = ref(false);

const profileId = ref<string | null>(null);
const profile = ref<TasteProfileSummary | null>(null);
const recommendations = ref<TasteRecommendationResult | null>(null);
const profileLoading = ref(false);
const recommendLoading = ref(false);
const actionError = ref<string | null>(null);
const feedbackLoadingId = ref<number | null>(null);

const hasSelection = computed(
  () => selectedArtists.value.length + selectedTracks.value.length + selectedGenres.value.length > 0,
);

async function loadModes() {
  modesLoading.value = true;
  try {
    const config = await getTasteModes();
    modes.value = Object.keys(config.modes) as TasteMode[];
    mode.value = config.service.defaultMode;
    limit.value = config.service.defaultLimit;
  } catch (error) {
    // Non-fatal: keep defaults so the UI still works.
    console.warn('Failed to load taste modes', error);
  } finally {
    modesLoading.value = false;
  }
}

async function runSearch() {
  const q = query.value.trim();
  searchError.value = null;
  searchLoading.value = true;
  try {
    if (searchKind.value === 'artists') {
      if (!q) { artistResults.value = []; return; }
      artistResults.value = (await searchArtists(q, { limit: 8 })).data;
    } else if (searchKind.value === 'tracks') {
      if (!q) { trackResults.value = []; return; }
      trackResults.value = (await searchTracks(q, { limit: 8 })).data;
    } else {
      const all = (await listGenres()).data;
      const qLower = q.toLowerCase();
      genreResults.value = qLower ? all.filter((g) => g.name.toLowerCase().includes(qLower)).slice(0, 12) : all.slice(0, 12);
    }
  } catch (error) {
    searchError.value = getErrorMessage(error);
  } finally {
    searchLoading.value = false;
  }
}

function addArtist(artist: DeezerArtist) {
  if (!selectedArtists.value.some((a) => a.id === artist.id)) selectedArtists.value.push(artist);
}
function removeArtist(id: number) {
  selectedArtists.value = selectedArtists.value.filter((a) => a.id !== id);
}
function addTrack(track: DeezerTrack) {
  if (!selectedTracks.value.some((t) => t.id === track.id)) selectedTracks.value.push(track);
}
function removeTrack(id: number) {
  selectedTracks.value = selectedTracks.value.filter((t) => t.id !== id);
}
function addGenre(genre: DeezerGenre) {
  if (!selectedGenres.value.some((g) => g.id === genre.id)) selectedGenres.value.push(genre);
}
function removeGenre(id: number) {
  selectedGenres.value = selectedGenres.value.filter((g) => g.id !== id);
}

function buildTasteInput() {
  return {
    artists: selectedArtists.value.map((a) => a.id),
    tracks: selectedTracks.value.map((t) => t.id),
    genres: selectedGenres.value.map((g) => g.id),
  };
}

async function buildProfile() {
  actionError.value = null;
  profileLoading.value = true;
  try {
    const result = await createTasteProfile(buildTasteInput());
    profileId.value = result.profileId;
    profile.value = result.profile;
  } catch (error) {
    actionError.value = getErrorMessage(error);
  } finally {
    profileLoading.value = false;
  }
}

async function loadRecommendations() {
  actionError.value = null;
  recommendLoading.value = true;
  try {
    const request = profileId.value
      ? { profileId: profileId.value, mode: mode.value, limit: limit.value, includeTracks: includeTracks.value }
      : { ...buildTasteInput(), mode: mode.value, limit: limit.value, includeTracks: includeTracks.value };
    recommendations.value = await getTasteRecommendations(request);
    profile.value = recommendations.value.profile;
  } catch (error) {
    actionError.value = getErrorMessage(error);
  } finally {
    recommendLoading.value = false;
  }
}

async function sendFeedback(artistId: number, type: 'like' | 'dislike' | 'already_know' | 'more_like_this') {
  if (!profileId.value) {
    actionError.value = 'Build a profile first so feedback can be saved.';
    return;
  }
  actionError.value = null;
  feedbackLoadingId.value = artistId;
  try {
    const result = await submitTasteFeedback(profileId.value, { type, artistId });
    profile.value = result.profile;
    // Refresh recommendations so feedback takes effect immediately.
    await loadRecommendations();
  } catch (error) {
    actionError.value = getErrorMessage(error);
  } finally {
    feedbackLoadingId.value = null;
  }
}

function formatFans(value: number | undefined): string {
  if (value === undefined) return 'unknown';
  return new Intl.NumberFormat().format(value);
}

onMounted(() => {
  void loadModes();
});
</script>

<template>
  <div class="app">
    <header class="header">
      <p class="eyebrow">Deezer-backed discovery</p>
      <h1>Music discovery</h1>
      <p class="lead">Search for artists, tracks, or genres. Build a taste profile, then get recommendations in familiar, adjacent, or deep-cuts modes.</p>
    </header>

    <div class="layout">
      <div class="stack">
        <section class="panel">
          <h2>1. Search</h2>
          <div class="field">
            <label for="kind">Search type</label>
            <select id="kind" v-model="searchKind">
              <option value="artists">Artists</option>
              <option value="tracks">Tracks</option>
              <option value="genres">Genres</option>
            </select>
          </div>
          <div class="field">
            <label for="q">Query</label>
            <div class="row">
              <input id="q" v-model="query" type="text" :placeholder="searchKind === 'genres' ? 'Filter genres (or leave blank)' : 'Search by name'" @keyup.enter="runSearch" />
              <button class="btn" :disabled="searchLoading" @click="runSearch">{{ searchLoading ? 'Searching...' : 'Search' }}</button>
            </div>
          </div>
          <p v-if="searchError" class="error">{{ searchError }}</p>

          <ul v-if="searchKind === 'artists' && artistResults.length" class="list">
            <li v-for="artist in artistResults" :key="artist.id" class="list-row">
              <div>
                <div>{{ artist.name }}</div>
                <div class="meta">{{ formatFans(artist.nb_fan) }} fans</div>
              </div>
              <button class="btn small" @click="addArtist(artist)">Add</button>
            </li>
          </ul>
          <ul v-else-if="searchKind === 'tracks' && trackResults.length" class="list">
            <li v-for="track in trackResults" :key="track.id" class="list-row">
              <div>
                <div>{{ track.title }}</div>
                <div class="meta">{{ track.artist.name }}</div>
              </div>
              <button class="btn small" @click="addTrack(track)">Add</button>
            </li>
          </ul>
          <ul v-else-if="searchKind === 'genres' && genreResults.length" class="list">
            <li v-for="genre in genreResults" :key="genre.id" class="list-row">
              <div>{{ genre.name }}</div>
              <button class="btn small" @click="addGenre(genre)">Add</button>
            </li>
          </ul>
          <p v-else class="empty">No results yet.</p>
        </section>

        <section class="panel">
          <div class="section-head">
            <h2>2. Taste profile</h2>
            <span class="meta">{{ hasSelection ? `${selectedArtists.length + selectedTracks.length + selectedGenres.length} selected` : 'Empty' }}</span>
          </div>

          <div v-if="selectedArtists.length" class="field">
            <label>Artists</label>
            <div class="row">
              <span v-for="artist in selectedArtists" :key="artist.id" class="pill">
                {{ artist.name }} <button class="btn small" style="margin-left:4px;padding:0 6px" @click="removeArtist(artist.id)">×</button>
              </span>
            </div>
          </div>
          <div v-if="selectedTracks.length" class="field">
            <label>Tracks</label>
            <div class="row">
              <span v-for="track in selectedTracks" :key="track.id" class="pill">
                {{ track.title }} <button class="btn small" style="margin-left:4px;padding:0 6px" @click="removeTrack(track.id)">×</button>
              </span>
            </div>
          </div>
          <div v-if="selectedGenres.length" class="field">
            <label>Genres</label>
            <div class="row">
              <span v-for="genre in selectedGenres" :key="genre.id" class="pill">
                {{ genre.name }} <button class="btn small" style="margin-left:4px;padding:0 6px" @click="removeGenre(genre.id)">×</button>
              </span>
            </div>
          </div>
          <p v-if="!hasSelection" class="empty">Add at least one artist, track, or genre.</p>

          <div class="row" style="margin-top:12px;">
            <button class="btn" :disabled="profileLoading || !hasSelection" @click="buildProfile">
              {{ profileLoading ? 'Building…' : (profileId ? 'Rebuild profile' : 'Build profile') }}
            </button>
            <span v-if="profileId" class="meta">Profile: {{ profileId.slice(0, 8) }}…</span>
          </div>
          <p v-if="actionError" class="error" style="margin-top:10px;">{{ actionError }}</p>
        </section>
      </div>

      <div class="stack">
        <section class="panel">
          <div class="section-head">
            <h2>3. Recommendations</h2>
            <span class="status">{{ recommendLoading ? 'Loading recommendations…' : (recommendations ? `${recommendations.artists.length} artists` : '') }}</span>
          </div>

          <div class="row" style="margin-bottom:12px;">
            <div class="field" style="margin:0; min-width:180px;">
              <label for="mode">Mode</label>
              <select id="mode" v-model="mode">
                <option v-for="m in modes" :key="m" :value="m">{{ m }}</option>
              </select>
            </div>
            <div class="field" style="margin:0; width:100px;">
              <label for="limit">Limit</label>
              <input id="limit" v-model.number="limit" type="number" min="1" max="30" />
            </div>
            <label style="display:flex; gap:8px; align-items:center; margin-top:22px; font-size:13px; color:var(--muted);">
              <input v-model="includeTracks" type="checkbox" /> Include tracks
            </label>
          </div>

          <div class="row" style="margin-bottom:8px;">
            <button class="btn primary" :disabled="recommendLoading || (!hasSelection && !profileId)" @click="loadRecommendations">
              {{ recommendLoading ? 'Loading…' : 'Get recommendations' }}
            </button>
            <span class="meta">Uses saved profile when available.</span>
          </div>

          <div v-if="recommendations?.artists.length" class="list">
            <div v-for="item in recommendations.artists" :key="item.artist.id" class="list-row">
              <div style="min-width:0;">
                <div style="display:flex; gap:8px; align-items:baseline; flex-wrap:wrap;">
                  <strong>{{ item.artist.name }}</strong>
                  <span class="meta">score {{ item.score.toFixed(2) }}</span>
                  <span v-if="item.popularityIndex !== null" class="meta">pop {{ item.popularityIndex.toFixed(2) }}</span>
                </div>
                <div class="meta">
                  {{ formatFans(item.artist.nb_fan) }} fans
                  <span v-if="item.genres.length"> · {{ item.genres.map((g) => g.name).join(', ') }}</span>
                </div>
                <div class="meta" v-if="item.reasons.length">{{ item.reasons[0] }}</div>
                <div class="feedback">
                  <button class="btn small" :disabled="feedbackLoadingId === item.artist.id" @click="sendFeedback(item.artist.id, 'like')">Like</button>
                  <button class="btn small" :disabled="feedbackLoadingId === item.artist.id" @click="sendFeedback(item.artist.id, 'dislike')">Dislike</button>
                  <button class="btn small" :disabled="feedbackLoadingId === item.artist.id" @click="sendFeedback(item.artist.id, 'already_know')">Know it</button>
                  <button class="btn small" :disabled="feedbackLoadingId === item.artist.id" @click="sendFeedback(item.artist.id, 'more_like_this')">More like this</button>
                </div>
                <details class="details">
                  <summary>Why this result</summary>
                  <div>Sources: {{ item.sourceKinds.join(', ') || 'n/a' }}</div>
                  <div>Connections: {{ item.connections.length }}</div>
                  <pre>{{ JSON.stringify({ breakdown: item.breakdown, reasons: item.reasons }, null, 2) }}</pre>
                </details>
              </div>
            </div>
          </div>
          <p v-else class="empty">No recommendations yet.</p>

          <details v-if="recommendations?.tracks.length" class="details" style="margin-top:14px;">
            <summary>Recommended tracks ({{ recommendations.tracks.length }})</summary>
            <ul class="list" style="margin-top:8px;">
              <li v-for="item in recommendations.tracks" :key="item.track.id" class="list-row">
                <div>
                  <div>{{ item.track.title }}</div>
                  <div class="meta">{{ item.track.artist.name }}</div>
                </div>
                <span class="meta">{{ item.score.toFixed(2) }}</span>
              </li>
            </ul>
          </details>
        </section>

        <section class="panel" v-if="profile">
          <div class="section-head">
            <h2>Profile details</h2>
            <span class="meta">{{ profile.favoriteArtists.length }} artists</span>
          </div>
          <div class="meta" style="margin-bottom:8px;">
            Genres: {{ Object.entries(profile.genreWeights).map(([id, weight]) => `${profile.favoriteGenres.find(g => g.id === Number(id))?.name ?? id} (${weight})`).join(', ') || 'none' }}
          </div>
          <div class="meta">Feedback — liked: {{ profile.feedback.liked.length }}, disliked: {{ profile.feedback.disliked.length }}, known: {{ profile.feedback.known.length }}, boosted: {{ profile.feedback.boost.length }}</div>
          <details class="details">
            <summary>Limitations</summary>
            <ul class="list" style="margin-top:8px;">
              <li v-for="(item, i) in profile.limitations" :key="i" class="meta">{{ item }}</li>
            </ul>
          </details>
        </section>
      </div>
    </div>
  </div>
</template>
