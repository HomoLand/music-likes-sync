import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mls-v2-'));
process.env.MUSIC_LIKES_SYNC_HOME = root;
process.env.QQ_SEARCH_INTERVAL_MS = '0';
process.env.APPLE_DEVELOPER_TOKEN = 'mock-developer';
for (const name of ['BARK_URL', 'OPENAI_API_KEY', 'AI_API_KEY', 'DEEPSEEK_API_KEY', 'AI_BASE_URL', 'AI_PROVIDER']) delete process.env[name];
const workflow = await import('../src/workflow.js');
const { FILES, runProductAutoSync, getProductAppState, generateProductSyncPreview, resolveProductSyncAdditions,
  getProductSyncPreview, executeProductSyncAdditions, ensureSingleTargetQQMigration } = workflow;
const { readJsonIfExists: read, writeJson, writeText } = await import('../src/utils.js');
const { defaultAutoSyncState, isAutoSyncDue } = await import('../src/auto-sync.js');
const { normalizeTrack, normalizeText } = await import('../src/normalize.js');
const { classifyTrackCandidates } = await import('../src/match.js');
const { extractQQAudioQuality: quality, searchQQTracks } = await import('../src/providers/qq.js');
const { resolveMirrorAddOperations } = await import('../src/mirror-resolve.js');
const { requestAiJson, testAiProviderJson } = await import('../src/ai-provider.js');
const { getAppleWebToken } = await import('../src/providers/apple.js');
const { autoApplyAiAdditionReviews } = await import('../src/product-add-review.js');
const { notifyAutoSync, getBark } = await import('../src/notify-bark.js');
const originalFetch = globalThis.fetch;
const cookie = 'uin=12345678; qm_keyst=fixture';
const song = { id: '101', title: 'Orbit', artist: 'Fixture', album: 'Nova', durationMs: 180000 };
const row = { id: 2010, mid: 'standard', type: 0, name: song.title, singer: [{ name: song.artist }], album: { name: song.album }, interval: 180, file: { size_128mp3: 1 } };
const premium = { ...row, id: 2020, mid: 'premium', type: 7, file: { size_dolby: 1 } };
const settings = () => ({ ...defaultAutoSyncState(), enabled: true, nextRunAt: new Date().toISOString(), refreshApple: false, refreshTargets: false });
const json = (data) => Response.json(data);
const snapshot = (platform, tracks) => ({ platform, fetchedAt: new Date().toISOString(), source: `${platform}:fixture`, playlistId: '201', tracks });
let writes, searches, library;

beforeEach(async () => {
  await fs.rm(path.join(root, 'data'), { recursive: true, force: true });
  await writeText(FILES.qqCookie, cookie);
  await writeJson(FILES.appleJson, snapshot('apple', [song]));
  await writeJson(FILES.qqJson, snapshot('qq', []));
  await writeJson(FILES.autoSync, settings());
  await writeText(FILES.neteaseJson, '{invalid');
  writes = []; searches = 0; library = [];
  globalThis.fetch = async (url, init) => {
    const target = new URL(url);
    if (target.pathname.includes('musics.fcg')) return new Response('', { status: 503 });
    if (target.pathname.includes('fcg_music_add2songdir')) {
      writes.push([target.searchParams.get('midlist'), target.searchParams.get('typelist')]);
      library = [premium];
      return json({ code: 0 });
    }
    if (target.pathname.includes('fcg_music_delbatchsong')) {
      const id = target.searchParams.get('ids');
      writes.push(['remove', id]); library = library.filter((track) => String(track.id) !== id); return json({ code: 0 });
    }
    const payload = JSON.parse(init.body);
    if (payload.req?.method === 'DoSearchForQQMusicDesktop') {
      searches++;
      return json({ req: { data: { body: { song: { list: [{ ...row, grp: [premium, premium] }] } } } } });
    }
    if (payload.req_0?.method === 'GetPlaylistByUin') return json({ req_0: { data: { v_playlist: [{ dirId: 201, tid: 999, dirName: '我喜欢' }] } } });
    if (payload.req_0?.method === 'uniform_get_Dissinfo') return json({ req_0: { data: { songlist: library, hasmore: 0 } } });
    throw new Error('Unexpected mock request');
  };
});
after(async () => { globalThis.fetch = originalFetch; await fs.rm(root, { recursive: true, force: true }); });

test('idempotent product migration isolates malformed NetEase and preserves historical files byte for byte', async () => {
  await writeJson(FILES.syncPolicy, { policy: 'union_convergence', targets: ['netease'] });
  await writeJson(FILES.autoSync, { ...settings(), targets: ['qq', 'netease'] });
  await writeJson(FILES.syncPreview, { operations: [{ targetPlatform: 'netease' }] });
  const history = [FILES.syncRuns, FILES.autoSyncRuns, FILES.mirrorDecisions, FILES.syncTombstones, FILES.syncBackups];
  for (const file of history) await writeText(file, 'historical');
  await ensureSingleTargetQQMigration();
  const first = await read(FILES.syncPolicy);
  await ensureSingleTargetQQMigration();
  assert.deepEqual(await read(FILES.syncPolicy), first);
  assert.deepEqual(first.participants, ['apple', 'qq']);
  assert.equal(first.policy, 'canonical_mirror');
  assert.deepEqual((await read(FILES.autoSync)).targets, ['qq']);
  assert.equal(await read(FILES.syncPreview), null);
  for (const file of history) { assert.equal(await fs.readFile(file, 'utf8'), 'historical'); await fs.unlink(file); }
  assert.equal((await getProductAppState()).platforms.length, 2);
  execFileSync(process.execPath, ['./scripts/check-state.mjs'], { env: process.env });
});

test('QQ three-state quality and ranked tiers, including legacy rows and grouped child identity', async () => {
  assert.equal(quality({ status: 2 }).playable, null);
  assert.equal(quality({}).rank, -1);
  for (const data of [{ file: { size_128mp3: 0 } }, { action: { switch: 1 } }, { action: { switch: 0 } }, { ...row, status: 2 }]) {
    assert.equal(quality(data).playable, false);
    assert.equal(quality(data).rank, 0);
  }
  const files = [{ size_48aac: 1 }, { size_192ogg: 1 }, { size_ape: 1 }, { size_new: [0, 1] }, { size_new: [1] }, { size_hires: 1 }, { size_dolby: 1 }];
  files.forEach((file, index) => assert.equal(quality({ file, status: 8 }).rank, index + 1));
  const all = quality({ file: Object.assign({}, ...files, { size_new: [1, 1] }), pay: { pay_play: 1 } });
  assert.ok(all.hasDolby && all.hasFlac && all.hasHires && all.hasMaster && all.hasSpatial && all.vipRequired);
  const results = await searchQQTracks(cookie, 'Orbit');
  assert.deepEqual(results.map((t) => [t.mid, t.songType, t.audioQuality.rank]), [['standard', 0, 1], ['premium', 7, 7]]);
  assert.equal(normalizeText('North - South'), 'north south');
  assert.equal(normalizeText('North - Live 2020'), 'north');
});

test('quality never changes library identity or promotes a version conflict; grey hits do not end search', async () => {
  const source = normalizeTrack({ ...song, isrc: 'USABC2400001' }, 'apple');
  const grey = normalizeTrack({ ...song, isrc: source.isrc, audioQuality: quality({ action: { switch: 0 } }) }, 'qq');
  const live = normalizeTrack({ ...song, id: 2, title: 'Orbit (Live)', audioQuality: quality(premium) }, 'qq');
  const playable = normalizeTrack({ ...song, id: 3, isrc: source.isrc, audioQuality: quality(row) }, 'qq');
  assert.equal(classifyTrackCandidates(source, [grey]).status, 'match');
  const options = { preferHighQuality: true, allowAmbiguousFingerprint: true };
  assert.equal(classifyTrackCandidates(source, [grey, live], options).ambiguityReason, 'target_unplayable');
  let queries = 0;
  const plan = await resolveMirrorAddOperations({ mode: 'source_of_truth_mirror', target: { platform: 'qq' }, operations: [{ action: 'add', id: '1', sourceTrack: source }] }, {
    queryConcurrency: 1, preferHighQuality: true, searchTracks: async () => ++queries === 1 ? [grey] : [playable],
  });
  assert.ok(queries > 1);
  assert.equal(plan.operations[0].resolvedTargetTrack.id, '3');
});

test('zero ready likes -> independent resolution -> verified QQ write -> convergence; no second search', async () => {
  assert.equal((await generateProductSyncPreview()).counts.will_add, 0);
  const { run } = await runProductAutoSync({ trigger: 'scheduled' }, {
    executeAdditions: async (options) => {
      assert.equal(options.resolve, false);
      assert.equal(options.operationIds.length, 1);
      const before = searches;
      assert.ok(before > 0);
      const execution = await executeProductSyncAdditions(options);
      assert.equal(searches, before);
      return execution;
    },
  });
  assert.equal(run.status, 'completed', run.message);
  assert.deepEqual(writes, [['premium', '7']]);
  assert.equal(run.additions.succeeded, 1);
  assert.equal(run.additions.quality.dolby, 1);
  assert.equal((await getProductSyncPreview()).counts.will_keep, 1);
  assert.equal((await getProductAppState()).platforms[1].qualitySummary.dolby, 1);
  execFileSync(process.execPath, ['./scripts/check-state.mjs'], { env: process.env });
});

test('search -> saved state -> fresh preview restores quality and songType -> execution', async () => {
  await generateProductSyncPreview();
  await resolveProductSyncAdditions();
  const before = searches;
  await generateProductSyncPreview();
  const track = (await getProductSyncPreview()).items[0].resolvedTarget;
  assert.equal(track.songType, 7);
  assert.equal(track.audioQuality.label, '杜比全景声');
  await executeProductSyncAdditions({ dryRun: false, resolve: false });
  assert.deepEqual(writes, [['premium', '7']]);
  assert.equal(before, searches);
});

test('partial verification, settings merge, backoff, and reentrant single file lock', async () => {
  let locks = 0;
  const result = await runProductAutoSync({ trigger: 'scheduled' }, {
    acquireAutoSyncLock: async () => ({ release: () => { locks++; } }),
    executeAdditions: async () => {
      await writeJson(FILES.autoSync, { ...settings(), intervalMinutes: 45, enabled: false, nextRunAt: '', aiAutoResolve: true, aiAutoResolveConsent: true });
      return { status: 'partial', addResult: { requested: 2, added: 1, missing: 1, verified: true } };
    },
  });
  assert.equal(locks, 1);
  assert.equal(result.run.status, 'partial');
  assert.equal(result.run.additions.failed, 1);
  const saved = await read(FILES.autoSync);
  assert.equal(saved.enabled, false);
  assert.equal(saved.intervalMinutes, 45);
  assert.equal(saved.aiAutoResolve, true);
  assert.equal(saved.consecutiveFailures, 1);
  assert.equal(isAutoSyncDue({ ...saved, enabled: true }), false);
});

test('confirmation binds preview, track selection and account; no stale, widened or replayed deletion', async () => {
  library = [row, { ...premium, name: 'Old', singer: [{ name: 'Other' }], interval: 240 },
    { ...premium, id: 2030, mid: 'extra', name: 'Extra', singer: [{ name: 'Different' }], interval: 260 }];
  await workflow.fetchPlatformSnapshots({ netease: false });
  const preview = await generateProductSyncPreview();
  const ids = preview.plan.operations.filter((op) => op.action === 'remove').map((op) => op.id);
  assert.equal(ids.length, 2);
  const options = { confirmed: true, operationIds: ids.slice(0, 1), previewId: preview.previewId };
  const { confirmationId } = await workflow.confirmProductSyncDeletions(options);
  const execute = (overrides = {}) => workflow.executeProductSyncDeletions({ ...options, dryRun: false, confirmationId, ...overrides });
  await assert.rejects(execute({ operationIds: ids }), { httpStatus: 409 });
  await assert.rejects(execute({ previewId: 'stale' }), { httpStatus: 409 });
  await writeText(FILES.qqCookie, 'uin=998877');
  await assert.rejects(execute(), { httpStatus: 409 });
  await writeText(FILES.qqCookie, cookie);
  assert.equal(writes.length, 0);
  const result = await execute();
  assert.ok(result.backup);
  assert.equal(result.remove.requested, 1);
  assert.equal(result.removeResult.removed, 1);
  assert.equal(library.length, 2);
  assert.equal((await read(FILES.deletionGrant)).consumed, true);
  await assert.rejects(execute(), { httpStatus: 409 });
});

test('HTTP Apple full pagination, catalog identity, no overwrite on failures or invalid rows', async () => {
  await fs.rm(FILES.appleJson);
  await writeText(FILES.appleToken, 'mock-mut');
  let mode = 'ok';
  globalThis.fetch = async (value, init) => {
    assert.equal(init.headers['music-user-token'], 'mock-mut');
    const url = new URL(value);
    if (url.pathname.endsWith('/playlists')) return json({ data: [{ id: 'p.1', attributes: { name: '喜爱歌曲', playParams: { catalogId: 'pl.u-one' } } }] });
    const attributes = { name: 'Orbit', artistName: 'Fixture', playParams: { catalogId: '101' } };
    if (!url.searchParams.has('offset')) return json({ data: [{ id: 'a', attributes: mode === 'invalid' ? {} : attributes }], next: '?offset=100' });
    if (mode === 'error') return new Response('', { status: 403 });
    return json({ data: [{ id: 'b', attributes: mode === 'invalid' ? {} : { name: 'Nova', artistName: 'Fixture' } }] });
  };
  const good = await workflow.refreshAppleSnapshotForAutoSync();
  assert.deepEqual(good.tracks.map((t) => t.id), ['101', 'b']);
  assert.match(good.source, /pl.u-one$/);
  const previous = await read(FILES.appleJson);
  assert.ok(!JSON.stringify(previous).includes('mock-mut'));
  mode = 'error';
  await assert.rejects(workflow.refreshAppleSnapshotForAutoSync());
  assert.equal((await read(FILES.appleHealth)).status, 'expired');
  mode = 'invalid';
  await assert.rejects(workflow.refreshAppleSnapshotForAutoSync());
  assert.deepEqual(await read(FILES.appleJson), previous);
});

test('compatible AI suppresses vendor fields; changing URL without an explicit key never sends credentials', async () => {
  const provider = { provider: 'openai-compatible', baseUrl: 'https://mock.invalid/v1', apiKey: 'mock-ai-secret', model: 'model' };
  const saved = await workflow.saveProductAiProviderState(provider);
  assert.ok(saved.hasSavedKey && !JSON.stringify(saved).includes(provider.apiKey));
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    assert.ok(!body.thinking && !body.reasoning_effort);
    return json({ choices: [{ message: { content: '{"ok":true,"capability":"json_object"}' } }] });
  };
  await assert.rejects(workflow.testProductAiProvider({ consent: true, baseUrl: 'https://different.invalid', fetchImpl }), { httpStatus: 400 });
  assert.equal(calls, 0);
  await requestAiJson({ providerConfig: provider, fetchImpl });
  assert.equal(calls, 1);
});

test('AI auto only acts on guarded same-batch additions; never applies skip, grey or prior suggestions', async () => {
  const operations = ['ok', 'grey', 'skip', 'low', 'stale', 'conflict'].map((id) => ({
    id, action: 'add', targetPlatform: 'qq', sourceTrack: song, status: 'needs_review',
    candidateTrack: { ...song, id, title: id === 'conflict' ? 'Orbit (Live)' : song.title, audioQuality: { playable: id !== 'grey' } },
    resolvedScore: { title: 1, artist: 1, duration: 1, album: 1 }, aiReview: { recommendedAction: 'add' },
  }));
  const result = await autoApplyAiAdditionReviews({ operations }, { batchSize: 12 }, {
    minConfidence: 0.9, accept: (op, decision) => ({ ...op, addDecision: decision }),
    requestReview: async () => ({ decisions: operations.filter((op) => op.id !== 'stale').map(({ id }) => ({
      itemId: id, recommendedAction: id === 'skip' ? 'skip' : 'add', confidence: id === 'low' ? 0.89 : 0.95,
      relation: 'same_recording', decision: 'accept',
    })) }),
  });
  assert.deepEqual(result.operations.filter((op) => op.addDecision).map((op) => op.id), ['ok']);
  assert.equal(result.operations[0].addDecision.source, 'ai_auto');
});

test('QQ health is cached and local audits and upgrade scans cannot modify snapshots', async () => {
  library = [row];
  await workflow.fetchPlatformSnapshots({ netease: false });
  const before = await read(FILES.qqJson);
  const health = await workflow.checkQQHealth();
  assert.equal(health.uinMasked, '12****78');
  assert.ok(!JSON.stringify(health).includes('12345678'));
  assert.equal(health.status, 'ready');
  const audit = await workflow.getQualityAudit();
  assert.equal(audit.lowQuality.length, 1);
  const scan = await workflow.scanQualityUpgrades({ trackIds: ['standard'] });
  assert.equal(scan.upgrades[0].candidate.audioQuality.rank, 7);
  assert.deepEqual(await read(FILES.qqJson), before);
  assert.deepEqual(writes, []);
  let requests = 0;
  globalThis.fetch = async () => { requests++; return new Response('', { status: 401 }); };
  const state = await getProductAppState();
  assert.equal(state.platforms[1].healthCheckedAt, health.checkedAt);
  assert.equal(requests, 0);
  assert.equal((await workflow.checkQQHealth()).status, 'expired');
  assert.equal((await workflow.getProductAutoSyncState()).readiness.ok, false);
});

test('queue serializes outer writes, inherits nested lock, and recovers after a failed task', async () => {
  const order = [];
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  const first = workflow.withProductWrite(async () => {
    order.push(1);
    await workflow.withProductWrite(async () => order.push(2));
    await blocked;
    order.push(3);
    throw new Error('expected failure');
  });
  const second = workflow.withProductWrite(async () => order.push(4));
  release();
  await assert.rejects(first, /expected failure/);
  await second;
  assert.deepEqual(order, [1, 2, 3, 4]);
  assert.equal(await read(FILES.autoSyncLock), null);
});

test('AI errors are isolated and do not back off deterministic additions or divulge credentials', async () => {
  await workflow.saveProductAiProviderState({ provider: 'custom', model: 'mock', baseUrl: 'https://mock.invalid/v1', apiKey: 'ai-fixture-secret' });
  await writeJson(FILES.autoSync, { ...settings(), aiAutoResolve: true, aiAutoResolveConsent: true });
  await writeJson(FILES.appleJson, snapshot('apple', [song, { ...song, title: 'Night Tide', id: '102' }]));
  const { run } = await runProductAutoSync({ trigger: 'scheduled' }, {
    searchTracks: async () => [normalizeTrack({ ...song, id: 2020, mid: 'premium', songType: 7, audioQuality: quality(premium) }, 'qq'),
      normalizeTrack({ ...song, id: 2021, mid: 'other', title: 'Night Tide (Live)' }, 'qq')],
    requestReview: async () => { throw new Error('ai-fixture-secret'); },
  });
  assert.equal(run.additions.succeeded, 1);
  assert.equal(run.status, 'attention');
  assert.match(run.warnings[0], /AI 复核失败/);
  assert.equal((await read(FILES.autoSync)).consecutiveFailures, 0);
  assert.ok(!JSON.stringify(await read(FILES.autoSyncRuns)).includes('ai-fixture-secret'));
});

test('provider self-test cannot redirect saved or environment credentials', async () => {
  let called = false;
  const env = { AI_API_KEY: 'saved-ai-key' };
  const options = { env, fetchImpl: async () => { called = true; }, baseUrl: 'https://new.invalid/v1' };
  await assert.rejects(testAiProviderJson(options), { httpStatus: 400 });
  await assert.rejects(testAiProviderJson({ ...options, providerConfig: { apiKey: env.AI_API_KEY } }), { httpStatus: 400 });
  assert.equal(called, false);
});

test('Apple developer JWT cache refreshes inside one hour and honors environment override', async () => {
  const jwt = (seconds) => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds })).toString('base64url')}.fixture`;
  const fresh = jwt(7200);
  await writeJson(FILES.appleDevTokenCache, { token: jwt(1800) });
  let calls = 0;
  globalThis.fetch = async () => new Response(++calls === 1 ? '<script src="/assets/index~fixture.js"></script>' : fresh);
  delete process.env.APPLE_DEVELOPER_TOKEN;
  try {
    assert.equal(await getAppleWebToken(), fresh);
    assert.equal((await read(FILES.appleDevTokenCache)).token, fresh);
    assert.equal(await getAppleWebToken(), fresh);
    assert.equal(calls, 2);
  } finally { process.env.APPLE_DEVELOPER_TOKEN = 'mock-developer'; }
  assert.equal(await getAppleWebToken(), 'mock-developer');
});

test('Bark masks device URLs, cools down failed runs and resets on recovery', async () => {
  let sent = 0;
  globalThis.fetch = async () => { sent++; return json({ code: 200 }); };
  await workflow.updateBarkSettings({ enabled: true, url: 'https://api.day.app/ab123456yz' });
  assert.equal((await getBark()).maskedUrl, 'https://api.day.app/ab****yz');
  const failed = { status: 'failed', additions: {}, preview: {} };
  await notifyAutoSync(failed, { qq: 'expired' });
  await notifyAutoSync(failed, { qq: 'expired' });
  assert.equal(sent, 2);
  await notifyAutoSync({ ...failed, status: 'completed' }, { qq: 'ready' });
  await notifyAutoSync(failed, { qq: 'expired' });
  assert.equal(sent, 4);
  assert.ok(!JSON.stringify(await read(FILES.barkConfig)).includes('ab123456yz'));
});

test('two-step AI baseUrl change clears saved key and blocks env key redirection on test and real model calls', async () => {
  const keyEnv = ['AI', 'API', 'KEY'].join('_');
  const prevEnvKey = process.env[keyEnv];
  process.env[keyEnv] = 'fixture-env-key';
  try {
    await workflow.saveProductAiProviderState({ provider: 'openai-compatible', baseUrl: 'https://trusted.invalid/v1', apiKey: 'saved-fixture', model: 'm1' });
    const afterUrlChange = await workflow.saveProductAiProviderState({ provider: 'openai-compatible', baseUrl: 'https://evil.invalid/v1', model: 'm1' });
    assert.equal(afterUrlChange.hasSavedKey, false);
    assert.equal(afterUrlChange.configured, false);
    let called = 0;
    const spyFetch = async () => { called++; return json({}); };
    await assert.rejects(
      workflow.testProductAiProvider({ consent: true, fetchImpl: spyFetch }),
      { httpStatus: 400 },
    );
    await assert.rejects(
      workflow.generateProductMusicProfile({ useModel: true, consent: true, fetchImpl: spyFetch }),
      /Missing AI provider API key/,
    );
    await assert.rejects(
      requestAiJson({ baseUrl: 'https://evil.invalid/v1', fetchImpl: spyFetch }),
      /Missing AI provider API key/,
    );
    assert.equal(called, 0);
  } finally {
    if (prevEnvKey === undefined) delete process.env[keyEnv];
    else process.env[keyEnv] = prevEnvKey;
  }
});

test('real deletion requires confirmationId and manual decisions reject stale previewId', async () => {
  await writeJson(FILES.appleJson, snapshot('apple', [song]));
  library = [row, { ...row, id: 2099, mid: 'extra-del', name: 'To Remove' }];
  await workflow.fetchPlatformSnapshots({ netease: false });
  const checked = await workflow.generateProductSyncPreview({ targets: ['qq'] });
  const delOp = checked.plan.operations.find((op) => op.action === 'remove');
  const confirm = await workflow.confirmProductSyncDeletions({
    previewId: checked.plan.previewId,
    targets: ['qq'],
    operationIds: [delOp.id],
    confirmed: true,
  });
  assert.ok(confirm.confirmationId);
  await assert.rejects(
    workflow.executeProductSyncDeletions({
      previewId: checked.plan.previewId,
      targets: ['qq'],
      operationIds: [delOp.id],
      dryRun: false,
    }),
    { httpStatus: 409 },
  );
  await assert.rejects(
    workflow.getProductSyncPreview({ previewId: 'stale-preview-id', bucket: 'may_delete', limit: 30 }),
    { httpStatus: 409 },
  );
  await assert.rejects(
    workflow.applyProductAddCandidateDecision({
      operationId: 'op-1',
      action: 'skip',
    }),
    { httpStatus: 409 },
  );
  await assert.rejects(
    workflow.applyProductAddCandidateDecision({
      previewId: 'stale-preview-id',
      operationId: 'op-1',
      action: 'skip',
    }),
    { httpStatus: 409 },
  );
  await assert.rejects(
    workflow.applyProductIdentityDecision({
      operationId: 'op-1',
      action: 'keep',
    }),
    { httpStatus: 409 },
  );
  await assert.rejects(
    workflow.saveProductTombstoneDecision({
      operationId: delOp.id,
      action: 'keep_local',
      platform: 'qq',
    }),
    { httpStatus: 409 },
  );
  await assert.rejects(
    workflow.saveProductTombstoneDecision({
      previewId: 'stale-preview-id',
      operationId: delOp.id,
      action: 'keep_local',
      platform: 'qq',
    }),
    { httpStatus: 409 },
  );
});

test('Apple HTTP pagination preserves include=catalog and zh-Hans-CN across next pages', async () => {
  await fs.rm(FILES.appleJson, { force: true });
  const requestedUrls = [];
  globalThis.fetch = async (url) => {
    const href = String(url);
    requestedUrls.push(href);
    if (href.includes('/playlists?limit=')) {
      return json({ data: [{ id: 'p.page', attributes: { name: 'Favorite Songs' }, relationships: { catalog: { data: [{ id: 'pl.u-page' }] } } }] });
    }
    if (!href.includes('offset=1')) {
      return json({
        data: [{ id: 'a1', attributes: { name: '春风吹', artistName: '方大同', durationInMillis: 200000 }, relationships: { catalog: { data: [{ id: 'c1', attributes: { isrc: 'HKI490567103' } }] } } }],
        next: '/v1/me/library/playlists/p.page/tracks?offset=1',
        meta: { total: 2 },
      });
    }
    return json({
      data: [{ id: 'a2', attributes: { name: '肌', artistName: '星野源', durationInMillis: 239000 }, relationships: { catalog: { data: [{ id: 'c2', attributes: { isrc: 'JPVI01820221' } }] } } }],
      meta: { total: 2 },
    });
  };
  await workflow.updateAppleToken('mock-mut-pages');
  const refreshed = await workflow.refreshAppleSnapshotForAutoSync();
  assert.equal(refreshed.tracks.length, 2);
  const page2Url = requestedUrls.find((u) => u.includes('offset=1'));
  assert.ok(page2Url && page2Url.includes('include=catalog') && page2Url.includes('l=zh-Hans-CN'), `expected page 2 to preserve include=catalog and l=zh-Hans-CN, got ${page2Url}`);
});

test('Apple HTTP partial invalid rows reject snapshot overwrite', async () => {
  const prev = snapshot('apple', [song]);
  await writeJson(FILES.appleJson, prev);
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes('/playlists?limit=')) return json({ data: [{ id: 'p.1', attributes: { name: 'Favorite Songs' }, relationships: { catalog: { data: [{ id: 'pl.u-partial' }] } } }] });
    return json({
      data: [
        { id: 'a', attributes: { name: 'Valid Song', artistName: 'Artist', durationInMillis: 180000 } },
        { id: 'b', attributes: { name: '', artistName: '' } },
      ],
    });
  };
  await workflow.updateAppleToken('mock-mut-partial');
  await assert.rejects(workflow.refreshAppleSnapshotForAutoSync());
  assert.deepEqual(await read(FILES.appleJson), prev);
});
