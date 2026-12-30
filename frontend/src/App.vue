<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getErrorMessage } from './api/http';
import { searchArtists } from './api/deezer';
import { getTasteModes, createTasteProfile, getTasteRecommendations } from './api/taste';
import type { DeezerArtist, DeezerTrack } from './types/deezer';
import type {
  TasteMode,
  TasteProfileSummary,
  TasteRankingWeights,
  TasteRecommendationResult,
} from './types/taste';

interface ArtistSlot {
  key: number;
  query: string;
  results: DeezerArtist[];
  selected: DeezerArtist | null;
  loading: boolean;
  opened: boolean;
}

interface DisplayTrack {
  track: DeezerTrack;
  note: string;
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
const profile = ref<TasteProfileSummary | null>(null);
const displayTracks = ref<DisplayTrack[]>([]);
const displayKey = ref(0);
const submitting = ref(false);
const loading = ref(false);
const formError = ref<string | null>(null);
const recommendError = ref<string | null>(null);
const seenTrackIds = new Set<number>();

const audio = new Audio();
audio.preload = 'none';
const activeTrackId = ref<number | null>(null);
const isPlaying = ref(false);
const audioError = ref<string | null>(null);
const searchTimers = new Map<number, ReturnType<typeof setTimeout>>();

const activeTrack = computed(() =>
  displayTracks.value.find((item) => item.track.id === activeTrackId.value) ?? null,
);
const titleColor = ref('#2f5f4a');
const visualizerColor = ref('#2f5f4a');
let colorRequest = 0;

function joinNames(names: string[], limit = 4): string {
  const unique = [...new Set(names.filter(Boolean))];
  const shown = unique.slice(0, limit);
  if (shown.length <= 1) return shown[0] ?? '';
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

const genreBreakdown = computed(() => {
  const data = profile.value;
  if (!data) return [];
  const names = new Map<number, string>();
  for (const genre of data.favoriteGenres) names.set(genre.id, genre.name);
  for (const artist of data.favoriteArtists) for (const genre of artist.genres) names.set(genre.id, genre.name);
  for (const track of data.favoriteTracks) for (const genre of track.genres) names.set(genre.id, genre.name);
  return Object.entries(data.genreWeights)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 7)
    .map(([id, weight]) => ({
      name: names.get(Number(id)) ?? `Genre ${id}`,
      percent: Math.round(Number(weight) * 100),
    }));
});

const eraBreakdown = computed(() => {
  const data = profile.value;
  if (!data) return [];
  return Object.entries(data.eraWeights)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([decade, weight]) => ({ decade: `${decade}s`, percent: Math.round(weight * 100) }));
});

const tasteParagraphs = computed(() => {
  const data = profile.value;
  if (!data) return [];
  const artistNames = data.favoriteArtists.map((artist) => artist.name);
  const genreNames = genreBreakdown.value.slice(0, 3).map((item) => item.name);
  const decades = eraBreakdown.value
    .filter((item) => item.percent >= 10)
    .sort((a, b) => b.percent - a.percent)
    .slice(0, 3)
    .map((item) => item.decade);
  const labels = data.attributes.labels.slice(0, 4);
  const adjacent = data.adjacentGenres.slice(0, 4).map((item) => item.genre.name);
  const paragraphs: string[] = [];

  paragraphs.push(
    `Your profile starts from ${joinNames(artistNames, 5)}. The album metadata attached to those artists points most strongly toward ${joinNames(genreNames, 3) || 'a mix of styles'}, so the grid beside this note is built around the sounds and scenes those records belong to rather than a general popularity chart.`,
  );
  paragraphs.push(
    `Where it comes from: ${decades.length ? `your favorite releases cluster in the ${joinNames(decades, 3)}` : 'the release dates in your favorites are scattered across several decades'}${labels.length ? `, with recurring labels such as ${joinNames(labels, 4)}` : ''}. Those era and catalog signals give the ranking a sense of lineage, alongside genre overlap and real Deezer artist connections.`,
  );
  paragraphs.push(
    `Who it is for: this shape of taste suits listeners who like ${joinNames(genreNames, 3) || 'genre-blurring records'} and are curious about artists linked to several favorites at once. Familiar mode stays close to the core sound, adjacent mode follows album-level genre neighbors, and deep-cuts leans toward quieter connections.`,
  );
  if (adjacent.length) {
    paragraphs.push(
      `Nearby territory: because these genres share albums with ${joinNames(adjacent, 4)}, the profile also reaches into ${joinNames(adjacent, 4)}. That co-occurrence is what lets the recommendations wander without losing the thread of what you already like.`,
    );
  }
  paragraphs.push(
    `A note on the signal: popularity here means Deezer visibility (fan and album counts, track rank), not cultural obscurity. Missing metadata is never invented — where a detail is unavailable, the ranking simply redistributes weight to the signals that do exist.`,
  );
  return paragraphs;
});

audio.onended = () => {
  isPlaying.value = false;
};
audio.onerror = () => {
  isPlaying.value = false;
  audioError.value = 'Preview could not be played.';
};

function stopPreview() {
  audio.pause();
  audio.removeAttribute('src');
  isPlaying.value = false;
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

function formatCount(value: number | undefined): string {
  return value === undefined ? 'some' : new Intl.NumberFormat().format(value);
}

/** Build honest info from real backend candidate genres/reasons, with artist info as fallback. */
function buildNote(track: DeezerTrack, result: TasteRecommendationResult): string {
  const candidate = result.artists.find((item) => item.artist.id === track.artist.id);
  const genres = candidate?.genres.map((genre) => genre.name).slice(0, 3) ?? [];
  const why = candidate?.reasons.find((reason) =>
    reason.startsWith('Shares profile genre') ||
    reason.startsWith('Adjacent album genre') ||
    reason.startsWith('Deezer related') ||
    reason.startsWith('Appears in Deezer artist radio') ||
    reason.startsWith('Shares verified album genre') ||
    reason.startsWith('Album genre matches'),
  );

  const parts: string[] = [];
  if (genres.length) parts.push(`Genre: ${genres.join(', ')}.`);
  if (why) parts.push(`You might like this because: ${why}.`);
  if (parts.length > 0) return parts.join(' ');

  const artist = candidate?.artist;
  if (artist) {
    return `${artist.name} has ${formatCount(artist.nb_fan)} fans and ${formatCount(artist.nb_album)} albums on Deezer.`;
  }
  return `A song by ${track.artist.name} from the album ${track.album.title}.`;
}

function toRgb(color: [number, number, number], targetLuminance: number): string {
  const [r, g, b] = color;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const scale = luminance > targetLuminance ? targetLuminance / luminance : 1;
  return `rgb(${Math.round(r * scale)}, ${Math.round(g * scale)}, ${Math.round(b * scale)})`;
}

function lighten(color: [number, number, number], amount: number): string {
  const [r, g, b] = color;
  return `rgb(${Math.round(r + (255 - r) * amount)}, ${Math.round(g + (255 - g) * amount)}, ${Math.round(b + (255 - b) * amount)})`;
}

/** Sample the cover on a small canvas to find its majority color (Deezer CDN allows CORS). */
function dominantColor(url: string): Promise<[number, number, number] | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        const context = canvas.getContext('2d');
        if (!context) return resolve(null);
        context.drawImage(image, 0, 0, 32, 32);
        const { data } = context.getImageData(0, 0, 32, 32);
        const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          const key = `${data[i] >> 5}-${data[i + 1] >> 5}-${data[i + 2] >> 5}`;
          const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
          bucket.count += 1;
          bucket.r += data[i];
          bucket.g += data[i + 1];
          bucket.b += data[i + 2];
          buckets.set(key, bucket);
        }
        const averages = [...buckets.values()].map((bucket) => ({
          count: bucket.count,
          rgb: [bucket.r / bucket.count, bucket.g / bucket.count, bucket.b / bucket.count] as [number, number, number],
        }));
        const nonWhite = averages.filter((item) => item.rgb.every((channel) => channel < 235));
        const pool = nonWhite.length > 0 ? nonWhite : averages;
        if (!pool.length) return resolve(null);
        pool.sort((a, b) => b.count - a.count);
        resolve(pool[0].rgb);
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

watch(activeTrack, async (item) => {
  const requestId = ++colorRequest;
  const fallback: [number, number, number] = [47, 95, 74];
  if (!item) {
    titleColor.value = toRgb(fallback, 0.18);
    visualizerColor.value = lighten(fallback, 0.55);
    return;
  }
  const dominant = (await dominantColor(coverFor(item.track))) ?? fallback;
  if (requestId !== colorRequest) return;
  titleColor.value = toRgb(dominant, 0.18);
  visualizerColor.value = lighten(dominant, 0.55);
}, { immediate: true });

function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function randomWeights(): Partial<TasteRankingWeights> {
  return {
    tasteSimilarity: 0.15 + Math.random() * 0.45,
    connectionStrength: 0.1 + Math.random() * 0.4,
    obscurityFit: 0.05 + Math.random() * 0.35,
    diversity: 0.1 + Math.random() * 0.45,
  };
}

async function fetchTracks(excludeSeen: boolean) {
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
      limit: 30,
      weights: randomWeights(),
    });
    profile.value = result.profile;

    const uniquePool = [
      ...new Map(
        result.tracks
          .map((item) => item.track)
          .filter((track) => Boolean(track.preview) && Boolean(coverFor(track)))
          .map((track) => [track.id, track] as const),
      ).values(),
    ];
    const pool = shuffled(uniquePool);
    const fresh = excludeSeen ? pool.filter((track) => !seenTrackIds.has(track.id)) : pool;
    const filler = shuffled(pool.filter((track) => !fresh.some((item) => item.id === track.id)));
    const picked = (fresh.length >= 4 ? fresh : [...fresh, ...filler]).slice(0, 4);

    displayTracks.value = picked.map((track) => ({ track, note: buildNote(track, result) }));
    for (const track of picked) seenTrackIds.add(track.id);
    activeTrackId.value = displayTracks.value[0]?.track.id ?? null;
    displayKey.value += 1;
    if (displayTracks.value.length === 0) {
      recommendError.value = 'No song previews are available for these recommendations.';
    }
  } catch (error) {
    displayTracks.value = [];
    activeTrackId.value = null;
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
    profile.value = created.profile;
    seenTrackIds.clear();
    stage.value = 'recommendations';
    await fetchTracks(false);
  } catch (error) {
    formError.value = getErrorMessage(error);
  } finally {
    submitting.value = false;
  }
}

function resetForm() {
  stopPreview();
  profileId.value = null;
  profile.value = null;
  displayTracks.value = [];
  activeTrackId.value = null;
  recommendError.value = null;
  formError.value = null;
  seenTrackIds.clear();
  for (const timer of searchTimers.values()) clearTimeout(timer);
  searchTimers.clear();
  slots.value = [createSlot(), createSlot()];
  stage.value = 'form';
}

let playRequest = 0;

async function playPreview(track: DeezerTrack) {
  const requestId = ++playRequest;
  audioError.value = null;
  if (!track.preview) {
    isPlaying.value = false;
    audioError.value = 'No preview available for this song.';
    return;
  }
  try {
    audio.pause();
    audio.src = track.preview;
    isPlaying.value = true;
    await audio.play();
    if (requestId !== playRequest) audio.pause();
  } catch {
    if (requestId === playRequest) {
      isPlaying.value = false;
      audioError.value = 'Preview could not be played.';
    }
  }
}

function selectCover(track: DeezerTrack) {
  if (activeTrackId.value === track.id && isPlaying.value) {
    playRequest += 1;
    stopPreview();
    return;
  }
  if (activeTrackId.value !== track.id) {
    activeTrackId.value = track.id;
    stopPreview();
  }
  void playPreview(track);
}

async function nextRecommendations() {
  await fetchTracks(true);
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
      <h1 class="brand">genrgate</h1>
      <div class="header-actions">
        <a
          class="icon-link"
          href="https://github.com/jyn626"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="GitHub profile"
          title="GitHub"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
            <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.05 11.05 0 0 1 5.79 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.14 0 1.54-.01 2.78-.01 3.16 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
          </svg>
        </a>
        <div class="info-wrap" tabindex="0" aria-label="About genrgate">
          <span class="info-icon" aria-hidden="true">i</span>
          <div class="info-tooltip" role="tooltip">
            genrgate learns your taste from the artists you pick and finds songs you might not have heard yet.
            Click a cover to hear a preview, or press Next to shuffle new picks.
          </div>
        </div>
      </div>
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
              <span class="pill selected-artist">
                <img v-if="slot.selected.picture_medium" :src="slot.selected.picture_medium" :alt="slot.selected.name" width="22" height="22" />
                {{ slot.selected.name }}
              </span>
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
                  <img class="suggestion-photo" :src="artist.picture_medium || artist.picture_small || artist.picture" :alt="artist.name" width="56" height="56" />
                  <span class="suggestion-name">{{ artist.name }}</span>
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

      <section v-else key="recommendations" class="panel recommendations">
        <div class="section-head">
          <h2>Recommended songs</h2>
          <div class="row">
            <select v-model="mode" aria-label="Discovery mode" @change="fetchTracks(false)">
              <option v-for="m in modes" :key="m" :value="m">{{ m }}</option>
            </select>
            <button type="button" class="btn" @click="resetForm">Change artists</button>
          </div>
        </div>

        <div class="recommendations-content">
          <aside class="taste-notes">
            <h3>Notes on your taste</h3>
            <p v-if="!profile" class="meta">Reading your profile...</p>
            <template v-else>
              <p v-for="(paragraph, index) in tasteParagraphs" :key="index" class="note-p">{{ paragraph }}</p>

              <h4>Preferred genres</h4>
              <ul v-if="genreBreakdown.length" class="note-list">
                <li v-for="genre in genreBreakdown" :key="genre.name">
                  <span>{{ genre.name }}</span>
                  <span class="meta">{{ genre.percent }}%</span>
                </li>
              </ul>
              <p v-else class="note-p">No album genre metadata was available for your picks.</p>

              <h4>Eras in your library</h4>
              <ul v-if="eraBreakdown.length" class="note-list">
                <li v-for="era in eraBreakdown" :key="era.decade">
                  <span>{{ era.decade }}</span>
                  <span class="meta">{{ era.percent }}%</span>
                </li>
              </ul>
              <p v-else class="note-p">Release dates were not available for these artists.</p>

              <h4>How this is put together</h4>
              <p class="note-p">
                Connections come from Deezer related artists, artist radio, album-verified genres, and release
                attributes. Each recommendation is scored for taste similarity, connection strength, and fit with
                the selected mode, then spread out so the four covers are not all from one narrow corner.
              </p>
              <ul v-if="profile.limitations.length" class="note-list note-limitations">
                <li v-for="(item, i) in profile.limitations" :key="i">{{ item }}</li>
              </ul>
            </template>
          </aside>

          <div class="songs-column">
            <p v-if="loading" class="status">Loading recommendations...</p>
            <p v-if="recommendError" class="error">{{ recommendError }}</p>
            <p v-if="audioError" class="error">{{ audioError }}</p>

            <div class="bottom-row">
              <button type="button" class="next-btn" :disabled="loading" @click="nextRecommendations">
                <span>Next</span>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14" />
                  <path d="m13 6 6 6-6 6" />
                </svg>
              </button>
            </div>

            <Transition name="covers" mode="out-in">
              <div :key="displayKey" class="cover-grid">
                <div v-for="item in displayTracks" :key="item.track.id" class="cover-tile">
                  <button
                    type="button"
                    class="cover-btn"
                    :class="{
                      active: activeTrackId === item.track.id,
                      playing: activeTrackId === item.track.id && isPlaying,
                    }"
                    :aria-label="`Play preview of ${item.track.title}`"
                    @click="selectCover(item.track)"
                  >
                    <img crossorigin="anonymous" :src="coverFor(item.track)" :alt="item.track.album.title" width="250" height="250" />
                    <span
                      v-if="activeTrackId === item.track.id"
                      class="cover-visualizer"
                      :class="{ playing: isPlaying }"
                      :style="{ color: visualizerColor }"
                      aria-hidden="true"
                    >
                      <span v-for="bar in 5" :key="bar" class="bar" :style="{ animationDelay: `${bar * 90}ms` }"></span>
                    </span>
                  </button>
                </div>
              </div>
            </Transition>

            <div class="now-playing-wrap">
              <Transition name="info" mode="out-in">
                <div v-if="activeTrack" :key="activeTrack.track.id" class="now-playing">
                  <div class="np-title" :style="{ color: titleColor }">{{ activeTrack.track.title }}</div>
                  <div class="np-line">{{ activeTrack.track.artist.name }}</div>
                  <div class="np-line">{{ activeTrack.track.album.title }}</div>
                  <p class="np-line np-note">{{ activeTrack.note }}</p>
                </div>
                <p v-else key="empty-info" class="empty">Click a cover to play a song preview.</p>
              </Transition>
            </div>

          </div>
        </div>
      </section>
    </Transition>
  </div>
</template>
