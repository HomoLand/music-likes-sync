import path from 'node:path';
import {
  DATA_DIR,
  ensureDirs,
  readJsonIfExists,
  writeJson,
} from '../utils.js';
import { normalizeTrack } from '../normalize.js';
import {
  compactAppleArtwork,
  compactApplePreviews,
  normalizeArtworkUrl,
  normalizeHttpUrl,
  trackArtworkUrl,
  trackPreviewUrl,
} from '../track-media.js';
import { buildAppleSnapshotFromTracks } from '../apple.js';
import { appleSourceIdentity } from '../auto-sync.js';

export const APPLE_DEV_TOKEN_CACHE = path.join(DATA_DIR, 'apple-dev-token-cache.json');

const DEFAULT_LIMIT = 12;
const DEFAULT_BATCH_SIZE = 20;
const APPLE_EQUIVALENT_BATCH_SIZE = 300;
const CACHE_FILE = path.join(DATA_DIR, 'apple-catalog-cache.json');
const CACHE_VERSION = 1;
const APPLE_SEARCH_SOURCE = String(process.env.APPLE_SEARCH_SOURCE || 'apple-web').trim().toLowerCase();
const APPLE_STOREFRONT = String(process.env.APPLE_STOREFRONT || 'us').trim().toLowerCase();
const APPLE_SEARCH_INTERVAL_MS = Math.max(
  0,
  Number(process.env.APPLE_SEARCH_INTERVAL_MS || 700),
);
const APPLE_RATE_LIMIT_RETRY_MS = parseDelayList(process.env.APPLE_RATE_LIMIT_RETRY_MS || '10000,30000');
const ITUNES_SEARCH_URL = 'https://itunes.apple.com/search';
const APPLE_MUSIC_WEB_URL = 'https://music.apple.com/us/new';
const APPLE_WEB_API_URL = 'https://amp-api.music.apple.com';

let catalogCachePromise = null;
let saveQueue = Promise.resolve();
let appleSearchQueue = Promise.resolve();
let lastAppleSearchAt = 0;
let appleWebToken; // undefined: load disk cache once; null: rejected by upstream

export async function searchAppleTracks(query, options = {}) {
  const keyword = String(query || '').trim();
  if (!keyword) return [];
  const limit = Math.min(25, Math.max(1, Number(options.limit || DEFAULT_LIMIT)));
  const refresh = Boolean(options.refresh);
  const cache = await loadCatalogCache();
  const storefront = normalizeStorefront(options.storefront);
  const cacheKey = `${storefront}:${catalogCacheKey(keyword)}`;
  const cached = cache.queries[cacheKey];
  if (!refresh && isReusableCatalogEntry(cached, limit)) {
    return cached.songs.slice(0, limit).map(normalizeAppleCatalogSong);
  }

  return enqueueAppleSearch(() => searchAppleTracksWithRetry({
    keyword,
    limit,
    cache,
    cacheKey,
    options: { ...options, storefront },
  }));
}

async function searchAppleTracksWithRetry({ keyword, limit, cache, cacheKey, options }) {
  const { storefront, onRetry } = options;
  let lastError = null;
  for (let attempt = 0; attempt <= APPLE_RATE_LIMIT_RETRY_MS.length; attempt += 1) {
    try {
      await throttleAppleSearch();
      const result = await searchAppleCatalog(keyword, limit, options);
      if (!result.songs.length && storefront !== 'cn') {
        const cn = await searchAppleCatalog(keyword, limit, { ...options, storefront: 'cn' });
        const equivalents = await fetchAppleEquivalentSongs(cn.songs.map((song) => song.id), options);
        const ids = [...equivalents.values()].flat().map((song) => song.id);
        const songs = await fetchAppleCatalogSongsByIds(ids, options);
        result.songs = songs.filter((song) => ids.includes(String(song.id)) && song.attributes).slice(0, limit).map(compactAppleApiSong);
      }
      const entry = {
        query: keyword,
        key: cacheKey,
        limit,
        storefront: result.storefront || '',
        source: result.source || APPLE_SEARCH_SOURCE,
        fetchedAt: new Date().toISOString(),
        songs: Array.isArray(result.songs) ? result.songs : [],
      };
      cache.queries[cacheKey] = entry;
      await saveCatalogCache(cache);
      return entry.songs.map(normalizeAppleCatalogSong);
    } catch (error) {
      lastError = error;
      if (!isAppleRateLimitError(error) || attempt >= APPLE_RATE_LIMIT_RETRY_MS.length) break;
      const delay = APPLE_RATE_LIMIT_RETRY_MS[attempt];
      if (typeof onRetry === 'function') {
        await onRetry({
          attempt: attempt + 1,
          retries: APPLE_RATE_LIMIT_RETRY_MS.length,
          delay,
        });
      }
      await sleep(delay);
    }
  }
  throw lastError;
}

function normalizeStorefront(value) {
  const storefront = String(value || APPLE_STOREFRONT).trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(storefront)) throw new Error('Apple Music 商店地区无效。');
  return storefront;
}

async function appleRequest(url, options = {}, musicUserToken = '', method = 'GET') {
  for (let attempt = 0; ; attempt++) {
    const token = (!attempt && options.token) || await getAppleWebToken(options);
    const response = await (options.fetchImpl || fetch)(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs || 20000),
      headers: {
        accept: 'application/json', authorization: `Bearer ${token}`,
        ...(musicUserToken ? { 'music-user-token': musicUserToken } : {}),
        origin: 'https://music.apple.com', referer: 'https://music.apple.com/',
        'accept-language': 'zh-CN,zh;q=0.9', 'user-agent': 'curl/8.0',
      },
    });
    const expired = [401, 403].includes(response.status);
    if (expired && !attempt && !process.env.APPLE_DEVELOPER_TOKEN && options.retry !== false) {
      appleWebToken = null;
      continue;
    }
    if (!response.ok) throw Object.assign(new Error(`Apple Music HTTP ${response.status}`), { expired });
    return response;
  }
}

export async function getAppleUserStorefront(musicUserToken, options = {}) {
  if (!musicUserToken?.trim()) throw new Error('缺少 Apple Music 用户令牌。');
  const response = await appleRequest(`${APPLE_WEB_API_URL}/v1/me/storefront?platform=web`, { ...options, timeoutMs: 15000 }, musicUserToken);
  const payload = await response.json();
  const id = payload?.data?.[0]?.id;
  if (!id) throw new Error('无法确定 Apple Music 商店地区。');
  return normalizeStorefront(id);
}

async function searchAppleCatalog(keyword, limit, options) {
  if (APPLE_SEARCH_SOURCE === 'itunes') return searchItunesTracks(keyword, limit, options);
  try {
    let result;
    for (const term of itunesFallbackTerms(keyword)) {
      result = await fetchAppleWebTracks(term, limit, options);
      if (result.songs.length) break;
    }
    return result;
  } catch (error) {
    try { return await searchItunesTracks(keyword, limit, options); } catch { throw error; }
  }
}

async function fetchAppleWebTracks(keyword, limit, options) {
  const { storefront } = options;
  const url = new URL(`${APPLE_WEB_API_URL}/v1/catalog/${storefront}/search`);
  url.search = new URLSearchParams({ term: keyword, types: 'songs', limit, platform: 'web', l: 'zh-Hans-CN' });
  const payload = await (await appleRequest(url, options)).json();
  return { storefront, source: 'apple-web', songs: (payload.results?.songs?.data || []).map(compactAppleApiSong) };
}

function compactAppleApiSong(song = {}) {
  const attrs = song.attributes || {};
  return {
    id: String(song.id || ''),
    type: song.type || 'songs',
    attributes: {
      name: attrs.name || '',
      artistName: attrs.artistName || '',
      albumName: attrs.albumName || '',
      durationInMillis: attrs.durationInMillis || 0,
      isrc: attrs.isrc || '',
      artwork: compactAppleArtwork(attrs.artwork),
      previews: compactApplePreviews(attrs.previews),
    },
  };
}

export async function resolveAppleTrackMedia(track = {}, options = {}) {
  const existingArtwork = trackArtworkUrl({ ...track, platform: 'apple' }, { size: options.artworkSize });
  const existingPreview = trackPreviewUrl(track);
  if (existingArtwork && existingPreview && options.refresh !== true) {
    return playableAppleMedia(existingArtwork, existingPreview);
  }

  const id = String(track.id || track.catalogId || '').trim();
  if (!id) throw new Error('缺少 Apple Music 歌曲 ID，无法解析试听。');
  const song = (await fetchAppleCatalogSongsByIds([id], options))[0] || {};
  const attrs = song.attributes || {};
  const artworkUrl = normalizeArtworkUrl(attrs.artwork?.url, { size: options.artworkSize, platform: 'apple' })
    || existingArtwork;
  const previewUrl = normalizeHttpUrl(attrs.previews?.[0]?.url) || existingPreview;
  return playableAppleMedia(artworkUrl, previewUrl);
}

export async function resolveAppleTracksMedia(tracks = [], options = {}) {
  const list = Array.isArray(tracks) ? tracks : [];
  const results = new Map();
  const missingIds = [];
  for (const track of list) {
    const id = String(track?.id || track?.catalogId || '').trim();
    if (!id) continue;
    const artworkUrl = trackArtworkUrl({ ...track, platform: 'apple' }, { size: options.artworkSize });
    const previewUrl = trackPreviewUrl(track);
    if (artworkUrl && options.refresh !== true) {
      results.set(id, playableAppleMedia(artworkUrl, previewUrl));
    } else {
      missingIds.push(id);
    }
  }

  for (const ids of chunkArray(unique(missingIds), Math.min(100, Math.max(1, Number(options.batchSize || 100))))) {
    const songs = await fetchAppleCatalogSongsByIds(ids, options);
    for (const song of songs) {
      const id = String(song?.id || '').trim();
      if (!id) continue;
      const attrs = song.attributes || {};
      results.set(id, playableAppleMedia(
        normalizeArtworkUrl(attrs.artwork?.url, { size: options.artworkSize, platform: 'apple' }),
        normalizeHttpUrl(attrs.previews?.[0]?.url),
      ));
    }
  }

  return list.map((track) => ({
    id: String(track?.id || track?.catalogId || '').trim(),
    media: results.get(String(track?.id || track?.catalogId || '').trim())
      || playableAppleMedia(trackArtworkUrl(track), trackPreviewUrl(track)),
  }));
}

export async function fetchAppleCatalogSongsByIds(ids, options = {}) {
  const values = unique(ids);
  if (!values.length) return [];
  const storefront = normalizeStorefront(options.storefront);
  const url = new URL(`${APPLE_WEB_API_URL}/v1/catalog/${storefront}/songs`);
  url.search = new URLSearchParams({ ids: values.join(','), platform: 'web', l: 'zh-Hans-CN' });
  const response = await appleRequest(url, options);
  const payload = await response.json();
  return Array.isArray(payload?.data) ? payload.data : [];
}

export async function fetchAppleEquivalentSongs(ids, options = {}) {
  const values = unique(ids).slice(0, APPLE_EQUIVALENT_BATCH_SIZE);
  if (!values.length) return new Map();
  const storefront = normalizeStorefront(options.storefront);
  const url = new URL(`${APPLE_WEB_API_URL}/v1/catalog/${storefront}/songs`);
  url.searchParams.set('filter[equivalents]', values.join(','));
  url.searchParams.set('platform', 'web');
  const response = await appleRequest(url, options);

  const payload = await response.json();
  const resources = new Map((payload?.data || []).map((song) => [String(song?.id || ''), song]));
  const equivalents = payload?.meta?.filters?.equivalents || {};
  return new Map(values.map((sourceId) => {
    const refs = Array.isArray(equivalents[sourceId]) ? equivalents[sourceId] : [];
    const songs = refs
      .filter((ref) => ref?.id)
      .map((ref) => resources.get(String(ref.id)) || ref)
      .map(compactAppleEquivalentSong);
    if (!songs.length && resources.has(sourceId)) {
      songs.push(compactAppleEquivalentSong(resources.get(sourceId)));
    }
    return [sourceId, songs];
  }));
}

function compactAppleEquivalentSong(song = {}) {
  const attrs = song.attributes || {};
  const trackNumber = Number(attrs.trackNumber || 0);
  const discNumber = Number(attrs.discNumber || 0);
  const releaseDate = String(attrs.releaseDate || '');
  return {
    id: String(song.id || ''),
    title: String(attrs.name || ''),
    artist: String(attrs.artistName || ''),
    album: String(attrs.albumName || ''),
    durationMs: Number(attrs.durationInMillis || 0),
    isrc: String(attrs.isrc || ''),
    ...(trackNumber ? { trackNumber } : {}),
    ...(discNumber ? { discNumber } : {}),
    ...(releaseDate ? { releaseDate } : {}),
  };
}

export async function getAppleWebToken(options = {}) {
  if (process.env.APPLE_DEVELOPER_TOKEN?.trim()) return process.env.APPLE_DEVELOPER_TOKEN.trim();
  if (appleWebToken === undefined) appleWebToken = await readJsonIfExists(APPLE_DEV_TOKEN_CACHE).catch(() => null);
  if (isReusableAppleWebToken(appleWebToken)) return appleWebToken.token;
  const home = await (options.fetchImpl || fetch)(APPLE_MUSIC_WEB_URL, {
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      accept: 'text/html,*/*',
      'user-agent': 'curl/8.0',
    },
  });
  if (!home.ok) throw new Error(`Apple Music web token page failed: HTTP ${home.status}`);
  const html = await home.text();
  const scriptPath = [...html.matchAll(/<script[^>]+src="([^"]*\/assets\/index~[^"]+\.js)"/g)]
    .map((match) => match[1])
    .find(Boolean);
  if (!scriptPath) throw new Error('Apple Music web token script not found');
  const scriptUrl = new URL(scriptPath, APPLE_MUSIC_WEB_URL);
  const script = await (options.fetchImpl || fetch)(scriptUrl, {
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      accept: 'application/javascript,*/*',
      'user-agent': 'curl/8.0',
    },
  });
  if (!script.ok) throw new Error(`Apple Music web token script failed: HTTP ${script.status}`);
  const source = await script.text();
  const token = (source.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/) || [])[0];
  if (!token) throw new Error('Apple Music web token not found');
  appleWebToken = {
    token,
    expiresAt: decodeJwtExpiry(token),
  };
  await writeJson(APPLE_DEV_TOKEN_CACHE, appleWebToken);
  return token;
}

function isReusableAppleWebToken(entry) {
  return Boolean(entry?.token && decodeJwtExpiry(entry.token) - Date.now() > 3600000);
}

function decodeJwtExpiry(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    const exp = Number(payload.exp || 0);
    return exp ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

const AMP_ORIGIN = APPLE_WEB_API_URL;
const LIBRARY = '/v1/me/library/playlists';

async function appleLibraryPages(musicUserToken, endpoint, options) {
  const seen = new Set();
  const rows = [];
  let expectedTotal = 0;
  let next = new URL(endpoint, AMP_ORIGIN);
  const carryParams = [...next.searchParams.entries()].filter(([key]) => key !== 'offset');
  const pathname = next.pathname;
  while (next) {
    if (next.origin !== AMP_ORIGIN || next.pathname !== pathname || seen.has(next.href)) throw new Error('Apple 分页地址异常。');
    seen.add(next.href);
    const response = await appleRequest(next.href, options, musicUserToken);
    const page = await response.json().catch(() => { throw new Error('Apple Music 分页无法解析。'); });
    if (!Array.isArray(page?.data) || page.errors?.length) throw new Error('Apple Music 分页不完整。');
    rows.push(...page.data);
    if (options.verifyOnly) break;
    expectedTotal = Math.max(expectedTotal, Number(page.meta?.total) || 0);
    next = page.next ? new URL(page.next, next) : null;
    if (next) {
      for (const [key, value] of carryParams) {
        if (!next.searchParams.has(key)) next.searchParams.set(key, value);
      }
    }
    if ((next && !page.data.length) || (!next && expectedTotal > rows.length)) throw new Error('Apple Music 分页缺失。');
  }
  return rows;
}

export async function verifyAppleUserToken(musicUserToken, options = {}) {
  await appleLibraryPages(musicUserToken, `${LIBRARY}?limit=1&l=zh-Hans-CN&platform=web`, { ...options, verifyOnly: true });
  return true;
}

export async function fetchAppleLikedViaHttp(musicUserToken, options = {}) {
  const playlists = await appleLibraryPages(musicUserToken, `${LIBRARY}?limit=100&l=zh-Hans-CN&platform=web`, options);
  const selected = selectAppleFavoritePlaylist(playlists);
  if (!selected) throw new Error('未找到 Apple Music 喜爱歌曲歌单。');
  const { playlistId, catalogId } = selected;
  const libraryUrl = `https://music.apple.com/library/playlist/${encodeURIComponent(playlistId)}`;
  const catalogUrl = catalogId ? `https://music.apple.com/cn/playlist/favorite-songs/${encodeURIComponent(catalogId)}` : '';
  const previous = options.source || options.current?.source || '';
  const same = [catalogUrl, libraryUrl].some((url) => url && appleSourceIdentity(url) === appleSourceIdentity(previous))
    || (!catalogId && options.current?.method === 'musickit-api' && options.current?.playlistId === playlistId);
  const source = same && /^https:\/\/music\.apple\.com\//i.test(previous) ? previous : catalogUrl || libraryUrl;
  const items = await appleLibraryPages(
    musicUserToken,
    `${LIBRARY}/${encodeURIComponent(playlistId)}/tracks?limit=100&include=catalog&l=zh-Hans-CN&platform=web`,
    options,
  );
  const rows = items.map((item) => {
    const catalog = item.relationships?.catalog?.data?.[0];
    const attrs = { ...catalog?.attributes, ...item.attributes };
    const id = attrs.playParams?.catalogId || catalog?.id || '';
    return {
      id: id || item.id, title: attrs.name, artist: attrs.artistName, album: attrs.albumName,
      durationMs: attrs.durationInMillis, isrc: attrs.isrc || catalog?.attributes?.isrc,
      artworkUrl: normalizeArtworkUrl(attrs.artwork?.url), previewUrl: attrs.previews?.[0]?.url,
      raw: { libraryId: item.id, catalogId: id },
    };
  });
  const snapshot = buildAppleSnapshotFromTracks(rows, source);
  if (rows.length > 0 && snapshot.tracks.length < rows.length) {
    throw new Error(`Apple Music 分页返回了 ${rows.length - snapshot.tracks.length} 首缺少标题或歌手的异常记录，已阻止覆盖可信快照。`);
  }
  return { ...snapshot, playlistId, method: 'musickit-api' };
}

async function searchItunesTracks(keyword, limit, options) {
  let lastError = null;
  let emptyResult = null;
  for (const term of itunesFallbackTerms(keyword)) {
    try {
      const result = await fetchItunesTracks(term, limit, options);
      if (result.songs.length || !emptyResult) emptyResult = result;
      if (result.songs.length) return result;
    } catch (error) {
      lastError = error;
      if (!/HTTP 403/i.test(error?.message || String(error || ''))) throw error;
    }
  }
  if (emptyResult) return emptyResult;
  throw lastError || new Error('Apple iTunes search failed');
}

async function fetchItunesTracks(keyword, limit, { storefront, fetchImpl = fetch }) {
  const url = new URL(ITUNES_SEARCH_URL);
  url.searchParams.set('term', keyword);
  url.searchParams.set('media', 'music');
  url.searchParams.set('entity', 'song');
  url.searchParams.set('country', storefront.toUpperCase());
  url.searchParams.set('limit', String(limit));
  const response = await fetchImpl(url, {
    redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: {
      accept: 'application/json,text/plain,*/*',
      'user-agent': 'curl/8.0',
    },
  });
  if (!response.ok) {
    throw new Error(`Apple iTunes search failed: HTTP ${response.status}`);
  }
  const payload = await response.json();
  return {
    storefront,
    source: 'itunes',
    songs: (payload.results || [])
      .filter((item) => item.wrapperType === 'track' && item.kind === 'song' && item.trackId)
      .map(compactItunesSong),
  };
}

function itunesFallbackTerms(keyword) {
  const value = String(keyword || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  const terms = [value];
  const withoutBrackets = value
    .replace(/\s*[\(\[（【].*?[\)\]）】]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (withoutBrackets) terms.push(withoutBrackets);
  const parts = withoutBrackets.split(/\s+/).filter(Boolean);
  if (parts.length > 1) terms.push(parts.slice(0, -1).join(' '));
  const originalParts = value.split(/\s+/).filter(Boolean);
  if (originalParts.length > 1) terms.push(originalParts.slice(0, -1).join(' '));
  return unique(terms).slice(0, 4);
}

function compactItunesSong(item) {
  return {
    id: String(item.trackId || ''),
    type: 'songs',
    attributes: {
      name: item.trackName || item.trackCensoredName || '',
      artistName: item.artistName || '',
      albumName: item.collectionName || item.collectionCensoredName || '',
      durationInMillis: item.trackTimeMillis || 0,
      isrc: '',
      artwork: compactAppleArtwork({
        url: String(item.artworkUrl100 || '').replace(/100x100bb/i, '{w}x{h}bb'),
      }),
      previews: compactApplePreviews(item.previewUrl ? [{ url: item.previewUrl }] : []),
    },
  };
}

async function enqueueAppleSearch(task) {
  const run = appleSearchQueue.then(task, task);
  appleSearchQueue = run.catch(() => {});
  return run;
}

async function throttleAppleSearch() {
  const now = Date.now();
  const waitMs = Math.max(0, lastAppleSearchAt + APPLE_SEARCH_INTERVAL_MS - now);
  if (waitMs > 0) await sleep(waitMs);
  lastAppleSearchAt = Date.now();
}

function isAppleRateLimitError(error) {
  return /HTTP 429|rate.?limit|too many/i.test(error?.message || String(error || ''));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseDelayList(value) {
  return String(value || '')
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isFinite(item) && item >= 0);
}

export async function getAppleCatalogCacheStats() {
  const cache = await loadCatalogCache();
  const songIds = new Set();
  let songs = 0;
  let withIsrc = 0;
  for (const entry of Object.values(cache.queries || {})) {
    for (const song of entry.songs || []) {
      songs += 1;
      const id = String(song?.id || '').trim();
      if (id) songIds.add(id);
      if (song?.attributes?.isrc) withIsrc += 1;
    }
  }
  return {
    version: cache.version,
    updatedAt: cache.updatedAt || '',
    queries: Object.keys(cache.queries || {}).length,
    songs,
    uniqueSongs: songIds.size,
    withIsrc,
    file: CACHE_FILE,
  };
}

export async function addAppleTracksToFavorites(trackIds, options = {}) {
  const ids = unique(trackIds);
  const batches = [];
  let accepted = 0;
  const token = options.musicUserToken?.trim();
  if (!token) throw new Error('缺少 Apple Music 用户令牌 (musicUserToken)。');
  // Apple Music POST /v1/me/favorites strictly rejects multi-ID calls (HTTP 400 code 40005: "Please provide a single (1) id").
  const delayMs = Math.max(0, Number(options.requestDelayMs ?? (options.fetchImpl ? 0 : 120)));
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    if (index > 0 && delayMs > 0) await sleep(delayMs);
    const url = new URL(`${APPLE_WEB_API_URL}/v1/me/favorites`);
    url.search = new URLSearchParams({ 'ids[songs]': id, l: 'zh-Hans-CN', platform: 'web' });
    try {
      const { status } = await appleRequest(url, options, token, 'POST');
      if (!isAcceptedWriteStatus(status)) throw new Error(`Apple Music HTTP ${status}`);
      batches.push({ status, requested: 1, ids: [id] });
      accepted += 1;
    } catch (error) {
      if (!accepted) throw error;
      return {
        ...writeResult(ids, accepted, batches),
        submitted: accepted + 1,
        missingIds: ids.slice(index),
        error: 'Apple Music 后续批次写入失败。',
      };
    }
  }
  return writeResult(ids, accepted, batches);
}

function normalizeAppleCatalogSong(song) {
  const attrs = song.attributes || {};
  return normalizeTrack({
    id: song.id,
    title: attrs.name,
    artists: attrs.artistName,
    album: attrs.albumName,
    durationMs: attrs.durationInMillis,
    isrc: attrs.isrc,
    artworkUrl: attrs.artwork?.url,
    previewUrl: attrs.previews?.[0]?.url,
    raw: song,
  }, 'apple');
}

function playableAppleMedia(artworkUrl, previewUrl) {
  return {
    platform: 'apple',
    artworkUrl: artworkUrl || '',
    previewUrl: previewUrl || '',
    playable: Boolean(previewUrl),
    reason: previewUrl ? '' : 'Apple Music 没有为这个版本提供公开试听片段。',
    expiresAt: '',
  };
}

function writeResult(ids, accepted, batches) {
  return {
    requested: ids.length,
    submitted: ids.length,
    accepted,
    added: accepted,
    alreadyPresent: 0,
    verified: false,
    pendingVerification: accepted > 0,
    missingIds: [],
    alreadyPresentIds: [],
    missingTracks: [],
    batches,
  };
}

function isAcceptedWriteStatus(status) {
  return status === 200 || status === 201 || status === 202 || status === 204;
}

function unique(items) {
  return [...new Set(items.map((item) => String(item || '').trim()).filter(Boolean))];
}

function chunkArray(items, size) {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

async function loadCatalogCache() {
  if (!catalogCachePromise) {
    catalogCachePromise = readCatalogCache();
  }
  return catalogCachePromise;
}

async function readCatalogCache() {
  await ensureDirs();
  const cache = await readJsonIfExists(CACHE_FILE);
  return {
    version: CACHE_VERSION,
    updatedAt: cache?.updatedAt || '',
    queries: sanitizeCatalogQueries(cache?.queries),
  };
}

function sanitizeCatalogQueries(value) {
  if (!value || typeof value !== 'object') return {};
  const queries = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!entry || typeof entry !== 'object') continue;
    queries[key] = {
      query: String(entry.query || ''),
      key: String(entry.key || key),
      limit: Math.max(0, Number(entry.limit || 0)),
      storefront: String(entry.storefront || ''),
      source: String(entry.source || ''),
      fetchedAt: String(entry.fetchedAt || ''),
      songs: Array.isArray(entry.songs) ? entry.songs.map(compactCachedSong).filter(Boolean) : [],
    };
  }
  return queries;
}

function compactCachedSong(song) {
  if (!song || typeof song !== 'object') return null;
  const attrs = song.attributes || {};
  return {
    id: String(song.id || ''),
    type: song.type || 'songs',
    attributes: {
      name: attrs.name || '',
      artistName: attrs.artistName || '',
      albumName: attrs.albumName || '',
      durationInMillis: attrs.durationInMillis || 0,
      isrc: attrs.isrc || '',
      artwork: compactAppleArtwork(attrs.artwork),
      previews: compactApplePreviews(attrs.previews),
    },
  };
}

async function saveCatalogCache(cache) {
  cache.updatedAt = new Date().toISOString();
  saveQueue = saveQueue.then(
    () => writeJson(CACHE_FILE, cache),
    () => writeJson(CACHE_FILE, cache),
  );
  return saveQueue;
}

function catalogCacheKey(query) {
  return String(query || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isReusableCatalogEntry(entry, limit) {
  return Boolean(
    entry
    && Array.isArray(entry.songs)
    && Number(entry.limit || 0) >= limit
  );
}

export function selectAppleFavoritePlaylist(items = []) {
  const normalizeName = (value) => String(value || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s·・_\-]+/gu, ' ');
  const favoriteNames = new Set([
    'favorite songs',
    'favourite songs',
    '喜爱歌曲',
    '喜爱的歌曲',
    '我喜欢的歌曲',
    '喜欢的歌曲',
  ].map(normalizeName));

  const item = Array.isArray(items)
    ? items.find((candidate) => favoriteNames.has(normalizeName(candidate?.attributes?.name)))
    : null;
  if (!item?.id) return null;

  const catalog = item.relationships?.catalog?.data?.find((candidate) => candidate?.id)
    || item.relationships?.catalog?.data?.[0]
    || null;
  return {
    name: String(item.attributes?.name || 'Favorite Songs'),
    playlistId: String(item.id),
    playlistType: String(item.type || 'library-playlists'),
    catalogId: String(catalog?.id || item.attributes?.playParams?.catalogId || ''),
  };
}
