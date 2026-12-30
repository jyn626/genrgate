<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { getErrorMessage } from './api/http';
import { searchArtists } from './api/deezer';
import { getTasteModes, createTasteProfile, getTasteRecommendations } from './api/taste';
import type { DeezerArtist, DeezerTrack } from './types/deezer';
import type { TasteMode } from './types/taste';

interface ArtistSlot {
  key: number;
  query: string;
  results: DeezerArtist[];
  selected: DeezerArtist | null;
  loading: boolean;
  opened: boolean;
}

let nextSlotKey = 0;
function createSlot(): ArtistSlot {
  return { key: ++nextSlotKey, query: '', results: [], selected: null, loading: false, opened: false };
}

const stage = ref<'form' | 'recommendations'>('form');
const slots = ref<ArtistSlot[]>([createSlot(), createSlot()]);
const selectedArtists = computed(() =>
  slots.value.map((slot) => slot.selected).filter((artist): artist is DeezerArtist => artist !== null),
);
const canSubmit = computed(() => selectedArtists.value.length >= 2 && !submitting.value);

const modes = ref<TasteMode[]>(['familiar', 'adjacent', 'deep-cuts']);
const mode = ref<TasteMode>('familiar');
const profileId = ref<string | null>(null);
const tracks = ref<DeezerTrack[]>([]);
const submitting = ref(false);
const loading = ref(false);
const formError = ref<string | null>(null);
const recommendError = ref<string | null>(null);

const audio = new Audio();
audio.preload = 'none';
const activeTrackId = ref<number | null>(null);
const audioError = ref<string | null>(null);
const searchTimers = new Map<number, ReturnType<typeof setTimeout>>();

audio.onended = () => {
  activeTrackId.value = null;
};
audio.onerror = () => {
  activeTrackId.value = null;
  audioError.value = 'Preview could not be played.';
};

function stopPreview() {
  audio.pause();
  audio.removeAttribute('src');
  activeTrackId.value = null;
  audioError.value = null;
}

function onQueryInput(slot: ArtistSlot) {
  slot.selected = null;
  slot.opened = true;
  const existing = searchTimers.get(slot.key);
  if (existing) clearTimeout(existing);

  const query = slot.query.trim();
  if (!query) {
    slot.results = [];
    slot.loading = false;
    return;
  }

  slot.loading = true;
  searchTimers.set(
    slot.key,
    setTimeout(async () => {
      try {
        const result = await searchArtists(query, { limit: 6 });
        if (slot.query.trim() === query) slot.results = result.data;
      } catch (error) {
        slot.results = [];
        formError.value = getErrorMessage(error);
      } finally {
        if (slot.query.trim() === query) slot.loading = false;
      }
    }, 250),
  );
}

function selectArtist(slot: ArtistSlot, artist: DeezerArtist) {
  const timer = searchTimers.get(slot.key);
  if (timer) clearTimeout(timer);
  slot.selected = artist;
  slot.query = artist.name;
  slot.results = [];
  slot.loading = false;
  slot.opened = false;
  formError.value = null;
}

function clearSlot(slot: ArtistSlot) {
  slot.selected = null;
  slot.query = '';
  slot.results = [];
  slot.opened = false;
}

function pickFirst(slot: ArtistSlot) {
  if (slot.results.length > 0) selectArtist(slot, slot.results[0]);
}

function addSlot() {
  if (slots.value.length < 6) slots.value.push(createSlot());
}

function removeSlot(key: number) {
  const timer = searchTimers.get(key);
  if (timer) clearTimeout(timer);
  searchTimers.delete(key);
  slots.value = slots.value.filter((slot) => slot.key !== key);
}

function coverFor(track: DeezerTrack): string {
  return track.album.cover_big || track.album.cover_medium || track.album.cover || '';
}

async function loadRecommendations() {
  loading.value = true;
  recommendError.value = null;
  stopPreview();
  try {
    const result = await getTasteRecommendations({
      ...(profileId.value
        ? { profileId: profileId.value }
        : { artists: selectedArtists.value.map((artist) => artist.id) }),
      mode: mode.value,
      includeTracks: true,
      limit: 9,
    });
    tracks.value = result.tracks
      .map((item) => item.track)
      .filter((track) => Boolean(track.preview) && Boolean(coverFor(track)))
      .slice(0, 4);
    if (tracks.value.length === 0) {
      recommendError.value = 'No song previews are available for these recommendations.';
    }
  } catch (error) {
    tracks.value = [];
    recommendError.value = getErrorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function submit() {
  if (!canSubmit.value) return;
  formError.value = null;
  submitting.value = true;
  try {
    const created = await createTasteProfile({ artists: selectedArtists.value.map((artist) => artist.id) });
    profileId.value = created.profileId;
    stage.value = 'recommendations';
    await loadRecommendations();
  } catch (error) {
    formError.value = getErrorMessage(error);
  } finally {
    submitting.value = false;
  }
}

function resetForm() {
  stopPreview();
  profileId.value = null;
  tracks.value = [];
  recommendError.value = null;
  formError.value = null;
  for (const timer of searchTimers.values()) clearTimeout(timer);
  searchTimers.clear();
  slots.value = [createSlot(), createSlot()];
  stage.value = 'form';
}

async function playPreview(track: DeezerTrack) {
  audioError.value = null;
  if (activeTrackId.value === track.id) {
    stopPreview();
    return;
  }
  if (!track.preview) {
    audioError.value = 'No preview available for this song.';
    return;
  }
  try {
    audio.pause();
    audio.src = track.preview;
    activeTrackId.value = track.id;
    await audio.play();
  } catch {
    activeTrackId.value = null;
    audioError.value = 'Preview could not be played.';
  }
}

onMounted(async () => {
  try {
    const config = await getTasteModes();
    modes.value = Object.keys(config.modes) as TasteMode[];
    mode.value = config.service.defaultMode;
  } catch {
    // Keep defaults if mode config is unavailable.
  }
});

onBeforeUnmount(() => {
  audio.pause();
  for (const timer of searchTimers.values()) clearTimeout(timer);
  searchTimers.clear();
});
</script>

<template>
  <div class="app">
    <header class="header">
      <p class="eyebrow">Deezer-backed discovery</p>
      <h1>Music discovery</h1>
      <p class="lead">Pick at least two favourite artists, then listen to previews of songs recommended for your taste.</p>
    </header>

    <Transition name="fade" mode="out-in">
      <section v-if="stage === 'form'" key="form" class="panel form-card">
        <div class="section-head">
          <h2>Your favourite artists</h2>
          <span class="meta">{{ selectedArtists.length }} selected</span>
        </div>
        <p class="meta">Search and select at least two artists to continue.</p>

        <form @submit.prevent="submit">
          <div v-for="(slot, index) in slots" :key="slot.key" class="field artist-field">
            <label :for="`artist-${slot.key}`">Favourite artist {{ index + 1 }}</label>
            <div v-if="slot.selected" class="row">
              <span class="pill selected-artist">{{ slot.selected.name }}</span>
              <button type="button" class="btn small" @click="clearSlot(slot)">Change</button>
              <button v-if="slots.length > 2" type="button" class="btn small" @click="removeSlot(slot.key)">Remove</button>
            </div>
            <template v-else>
              <input
                :id="`artist-${slot.key}`"
                v-model="slot.query"
                type="text"
                autocomplete="off"
                placeholder="Search for an artist"
                @input="onQueryInput(slot)"
                @focus="slot.opened = true"
                @keyup.enter.prevent="pickFirst(slot)"
              />
              <ul v-if="slot.opened && slot.results.length" class="list suggestions">
                <li v-for="artist in slot.results" :key="artist.id" class="list-row">
                  <span>{{ artist.name }}</span>
                  <button type="button" class="btn small" @click="selectArtist(slot, artist)">Select</button>
                </li>
              </ul>
              <p v-if="slot.loading" class="meta">Searching...</p>
            </template>
          </div>

          <p v-if="formError" class="error">{{ formError }}</p>

          <div class="row" style="margin-top: 12px;">
            <button type="submit" class="btn primary" :disabled="!canSubmit">
              {{ submitting ? 'Loading...' : 'Get recommendations' }}
            </button>
            <button v-if="slots.length < 6" type="button" class="btn" @click="addSlot">Add another artist</button>
          </div>
        </form>
      </section>

      <section v-else key="recommendations" class="panel">
        <div class="section-head">
          <h2>Recommended songs</h2>
          <div class="row">
            <select v-model="mode" aria-label="Discovery mode" @change="loadRecommendations">
              <option v-for="m in modes" :key="m" :value="m">{{ m }}</option>
            </select>
            <button type="button" class="btn" @click="resetForm">Change artists</button>
          </div>
        </div>

        <p v-if="loading" class="status">Loading recommendations...</p>
        <p v-if="recommendError" class="error">{{ recommendError }}</p>
        <p v-if="audioError" class="error">{{ audioError }}</p>

        <div class="cover-grid">
          <div v-for="track in tracks" :key="track.id" class="cover-tile">
            <button
              type="button"
              class="cover-btn"
              :class="{ playing: activeTrackId === track.id }"
              :aria-label="`Play preview of ${track.title}`"
              @click="playPreview(track)"
            >
              <img :src="coverFor(track)" :alt="track.album.title" width="250" height="250" />
            </button>
            <div v-if="activeTrackId === track.id" class="title-card">
              {{ track.title }}
            </div>
          </div>
        </div>

        <p v-if="!loading && tracks.length === 0 && !recommendError" class="empty">No recommendations yet.</p>
      </section>
    </Transition>
  </div>
</template>
