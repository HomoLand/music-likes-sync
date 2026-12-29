import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mls-apple-http-'));
process.env.MUSIC_LIKES_SYNC_HOME = root;
process.env.APPLE_SEARCH_INTERVAL_MS = '0';
process.env.APPLE_SEARCH_SOURCE = 'apple-web';
delete process.env.APPLE_DEVELOPER_TOKEN;
after(() => fs.rm(root, { recursive: true, force: true }));
const { addAppleTracksToFavorites, getAppleUserStorefront, searchAppleTracks, verifyAppleUserToken } = await import('../src/providers/apple.js');
const attributes = { name: 'Orbit', artistName: 'Fixture', albumName: 'Nova', durationInMillis: 180000, isrc: 'USABC1234567',
  artwork: { url: 'https://example.org/art.jpg' }, previews: [{ url: 'https://example.org/song.m4a' }] };
const search = (ids) => Response.json({ results: { songs: { data: ids.map((id) => ({ id, attributes })) } } });

test('storefront and favorites renew a rejected developer token once, not a pinned one', async () => {
  const token = 'eyJ0.' + Buffer.from(JSON.stringify({ exp: 4000000000 })).toString('base64url') + '.fixture';
  for (const task of ['storefront', 'favorites', 'playlists']) {
    const calls = [];
    const options = { token: 'fixture', musicUserToken: 'fixture', fetchImpl: async (value, init) => {
      const url = new URL(value);
      assert.equal(init.redirect, 'error');
      if (url.hostname === 'music.apple.com') {
        assert.equal(init.headers['music-user-token'], undefined);
        return new Response(url.pathname.includes('/assets/') ? token : '<script src="/assets/index~fixture.js"></script>');
      }
      assert.ok(url.pathname.endsWith(`/${task}`));
      assert.equal(init.headers['music-user-token'], 'fixture');
      calls.push(init.headers.authorization);
      if (calls.length === 1) return new Response(null, { status: task === 'playlists' ? 403 : 401 });
      return task === 'favorites' ? new Response(null, { status: 202 }) : Response.json({ data: [{ id: 'US' }] });
    } };
    if (task === 'storefront') assert.equal(await getAppleUserStorefront('fixture', options), 'us');
    if (task === 'favorites') assert.equal((await addAppleTracksToFavorites(['1'], options)).accepted, 1);
    if (task === 'playlists') assert.equal(await verifyAppleUserToken('fixture', options), true);
    assert.deepEqual(calls, ['Bearer fixture', `Bearer ${token}`]);
  }
  process.env.APPLE_DEVELOPER_TOKEN = 'fixture';
  let count = 0;
  await assert.rejects(getAppleUserStorefront('fixture', { fetchImpl: async () => { count++; return new Response(null, { status: 401 }); } }), { expired: true });
  assert.equal(count, 1);
});

test('storefront cache isolation, localized catalog and iTunes country', async () => {
  const calls = [];
  const fetchImpl = async (value) => {
    const url = new URL(value);
    calls.push(url.pathname);
    assert.equal(url.searchParams.get('l'), 'zh-Hans-CN');
    return search([url.pathname.includes('/cn/') ? '11' : '12']);
  };
  for (const storefront of ['cn', 'US', 'us']) {
    const songs = await searchAppleTracks('Orbit', { storefront, fetchImpl });
    assert.equal(songs[0].id, storefront === 'cn' ? '11' : '12');
  }
  assert.deepEqual(calls, ['/v1/catalog/cn/search', '/v1/catalog/us/search']);
  const result = await searchAppleTracks('fallback', { storefront: 'jp', fetchImpl: async (value) => {
    const url = new URL(value);
    if (url.hostname !== 'itunes.apple.com') return new Response(null, { status: 503 });
    assert.equal(url.searchParams.get('country'), 'JP');
    return Response.json({ results: [{ wrapperType: 'track', kind: 'song', trackId: 13, trackName: 'fallback' }] });
  } });
  assert.equal(result[0].id, '13');
});

test('empty local catalog maps Chinese ids and hydrates only local equivalents', async () => {
  const calls = [];
  const songs = await searchAppleTracks('translated', { storefront: 'us', fetchImpl: async (value) => {
    const url = new URL(value);
    calls.push(url.pathname);
    if (url.pathname.endsWith('/search')) return search(url.pathname.includes('/cn/') ? ['31'] : []);
    if (url.searchParams.get('filter[equivalents]') === '31') {
      return Response.json({ data: [{ id: '32' }], meta: { filters: { equivalents: { 31: [{ id: '32' }] } } } });
    }
    assert.equal(url.searchParams.get('ids'), '32');
    return Response.json({ data: [{ id: '32', attributes }] });
  } });
  assert.deepEqual(calls, ['/v1/catalog/us/search', '/v1/catalog/cn/search', '/v1/catalog/us/songs', '/v1/catalog/us/songs']);
  assert.equal(songs[0].id, '32');
  assert.equal(songs[0].title, attributes.name);
  assert.equal(songs[0].raw.attributes.isrc, attributes.isrc);
  assert.equal(songs[0].raw.attributes.previews[0].url, attributes.previews[0].url);
});

test('favorites batch sizes, accepted pending verification and partial errors preserve progress', async () => {
  await assert.rejects(addAppleTracksToFavorites(['1']), /musicUserToken/);
  const ids = Array.from({ length: 53 }, (_, i) => String(i + 1));
  for (const partial of [false, true]) {
    const sizes = [];
    const sample = ids.slice(0, 4);
    const result = await addAppleTracksToFavorites(sample, { musicUserToken: 'fixture', batchSize: partial ? 99 : undefined,
      fetchImpl: async (value, init) => {
        const url = new URL(value);
        assert.equal(url.pathname, '/v1/me/favorites');
        assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'error');
        assert.equal(url.searchParams.get('l'), 'zh-Hans-CN');
        sizes.push(url.searchParams.get('ids[songs]').split(',').length);
        return new Response(null, { status: partial && sizes.length === 3 ? 503 : sizes.length === 1 ? 202 : 204 });
      } });
    assert.deepEqual(sizes, partial ? [1, 1, 1] : [1, 1, 1, 1]);
    assert.equal(result.requested, sample.length);
    assert.equal(result.accepted, partial ? 2 : 4);
    assert.equal(result.added, result.accepted);
    assert.equal(result.pendingVerification, true);
    assert.equal(result.verified, false);
    assert.equal(Boolean(result.error), partial);
    if (partial) assert.deepEqual(result.missingIds, ['3', '4']);
  }
});
