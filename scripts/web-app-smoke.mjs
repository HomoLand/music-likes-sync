#!/usr/bin/env node

import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(readArg('--port') || process.env.PORT || 0) || await pickFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'music-likes-sync-web-app-smoke-'));

await seedReactAppFixtures(tempRoot);

execSync('npm run check:web-app', {
  cwd: ROOT,
  stdio: 'pipe',
  env: {
    ...process.env,
    NO_UPDATE_NOTIFIER: '1',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  },
  windowsHide: true,
});

const child = spawn(process.execPath, ['src/server.js', String(port)], {
  cwd: ROOT,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    MUSIC_LIKES_SYNC_HOME: tempRoot,
    MUSIC_LIKES_SYNC_OTEL_ENABLED: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});

let stdout = '';
let stderr = '';
child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');
child.stdout.on('data', (chunk) => { stdout += chunk; });
child.stderr.on('data', (chunk) => { stderr += chunk; });

try {
  await waitForServer();

  const health = await fetchJson('/healthz');
  assert(health.ok === true && health.status === 'ok', '/healthz should return ok');

  const app = await fetchText('/');
  assert(app.status === 200, `/ should serve React index, got ${app.status}`);
  assert(app.contentType.includes('text/html'), '/ should return HTML');
  assert(app.body.includes('<div id="root"></div>'), '/ should include the React root');
  assert(app.body.includes('/app/assets/'), '/ should reference assets below /app/');
  assert(!/[="']\/assets\//u.test(app.body), '/ should not reference root-relative Vite assets');

  const appAlias = await fetchText('/app/');
  assert(appAlias.status === 200 && appAlias.body.includes('<div id="root"></div>'), '/app/ should serve React index');

  const appNoSlash = await fetchText('/app');
  assert(appNoSlash.status === 200 && appNoSlash.body.includes('<div id="root"></div>'), '/app should serve React index');

  const routeFallback = await fetchText('/review');
  assert(routeFallback.status === 200 && routeFallback.body.includes('<div id="root"></div>'), 'SPA fallback should return React index');

  const assets = [...new Set([...app.body.matchAll(/["'](\/app\/assets\/[^"']+)["']/gu)].map((match) => match[1]))];
  assert(assets.length >= 2, `React index should reference CSS and JS assets, got ${assets.length}`);
  const fetchedAssets = [];
  for (const assetPath of assets) {
    const asset = await fetchText(assetPath);
    assert(asset.status === 200, `${assetPath} should be served, got ${asset.status}`);
    assert(!asset.contentType.includes('text/html'), `${assetPath} should not be served as HTML`);
    fetchedAssets.push({ path: assetPath, contentType: asset.contentType, bytes: asset.body.length });
  }

  const webpAsset = await fetchText('/app/assets/music/platform-qq.webp');
  assert(webpAsset.status === 200, 'QQ platform icon should be served');
  assert(webpAsset.contentType.includes('image/webp'), `WebP icon should return image/webp, got ${webpAsset.contentType}`);

  const missingAsset = await fetchText('/app/assets/missing-web-app-smoke.js');
  assert(missingAsset.status === 404, `missing React asset should 404, got ${missingAsset.status}`);
  const traversal = await fetchText('/app/%2e%2e%2fpackage.json');
  assert(traversal.status === 403, `React app route should block path traversal, got ${traversal.status}`);
  const rootTraversal = await fetchText('/%2e%2e%2fpackage.json');
  assert(rootTraversal.status === 403, `root React app route should block path traversal, got ${rootTraversal.status}`);

  const appState = await fetchJson('/api/app/state');
  assert(appState.ok, '/api/app/state should return ok for the React app');
  assert(Array.isArray(appState.data?.platforms), '/api/app/state should return platform rows');
  assert(appState.data.platforms.length === 2, 'V2 /api/app/state should focus on Apple + QQ');
  assert(appState.data.platforms.some((p) => p.platform === 'apple' && p.tracks === 3), 'state should expose Apple track count');
  assert(appState.data.platforms.some((p) => p.platform === 'qq' && p.tracks === 3 && p.qualitySummary?.total === 3), 'state should expose QQ tracks and quality summary');

  const qualityAudit = await fetchJson('/api/quality/audit');
  assert(qualityAudit.ok, '/api/quality/audit should return ok');
  assert(qualityAudit.data?.summary?.total === 3, 'quality audit should analyze all QQ tracks');
  assert(qualityAudit.data?.summary?.dolby === 1, 'quality audit should count Dolby track');
  assert(qualityAudit.data?.summary?.unplayable === 1, 'quality audit should detect unplayable grey track');

  const barkState = await fetchJson('/api/notify/bark');
  assert(barkState.ok && barkState.data?.configured === false, '/api/notify/bark should return disabled default');

  const aiProvider = await fetchJson('/api/ai/provider');
  assert(aiProvider.ok, '/api/ai/provider should return ok');
  assert(!JSON.stringify(aiProvider.data).includes('sk-'), 'AI provider summary must not expose API keys');

  const syncCheck = await postJson('/api/sync/check', {
    policy: 'canonical_mirror',
    targets: ['qq'],
    deletionPolicy: 'ask',
    threshold: 0.82,
    reviewThreshold: 0.68,
  });
  assert(syncCheck.ok && syncCheck.data?.previewId, '/api/sync/check should return a preview id');
  assert(Number(syncCheck.data?.counts?.needs_confirmation || 0) > 0, '/api/sync/check should place unresolved additions in needs_confirmation');

  const preview = await fetchJson('/api/sync/preview?bucket=needs_confirmation&limit=30');
  assert(preview.ok && Array.isArray(preview.data?.items), '/api/sync/preview should return preview items');
  assert(preview.data.items.some((item) => item.title === 'New Day'), 'preview should include missing Apple track');

  const resolution = await postJson('/api/sync/resolve-additions', {
    targets: ['qq'],
    bucket: 'needs_confirmation',
    resolveLimit: 10,
    searchLimit: 3,
  });
  assert(resolution.ok, '/api/sync/resolve-additions should return ok');

  const candidateIds = await markReactAddCandidates(tempRoot);
  const missingPreviewDecision = await postJson('/api/sync/addition-decision', {
    operationId: candidateIds[0],
    action: 'accept_candidate',
  });
  assert(missingPreviewDecision.ok === false, '/api/sync/addition-decision should reject missing previewId');

  const acceptedCandidate = await postJson('/api/sync/addition-decision', {
    previewId: preview.data.previewId,
    operationId: candidateIds[0],
    action: 'accept_candidate',
  });
  assert(acceptedCandidate.ok, '/api/sync/addition-decision should accept local candidate with current previewId');
  assert(acceptedCandidate.data?.operation?.status === 'ready', 'accepted candidate should become ready');

  const additionDryRun = await postJson('/api/sync/execute-additions', {
    dryRun: true,
    targets: ['qq'],
  });
  assert(additionDryRun.ok, '/api/sync/execute-additions dry-run should return ok');
  assert(Number(additionDryRun.data?.remove?.requested || 0) === 0, 'add execution must stay add-only');

  const realAdditionBlocked = await postJson('/api/sync/execute-additions', {
    dryRun: false,
    targets: ['qq'],
  });
  assert(realAdditionBlocked.ok === false, 'real additions should be blocked when QQ credential is missing');

  const switchToMirror = await postJson('/api/sync/mode', { mode: 'canonical_mirror' });
  assert(switchToMirror.ok, '/api/sync/mode should switch to canonical_mirror for deletion confirmation check');
  const mirrorSyncCheck = await postJson('/api/sync/check', {});
  assert(mirrorSyncCheck.ok && mirrorSyncCheck.data?.previewId, 'canonical_mirror /api/sync/check should return previewId');

  const mayDeletePreview = await fetchJson('/api/sync/preview?bucket=may_delete&limit=30');
  const currentPreviewId = mayDeletePreview.data?.previewId || mirrorSyncCheck.data.previewId;
  const deleteIds = (mayDeletePreview.data?.items || []).map((item) => item.id).filter(Boolean);
  assert(deleteIds.length > 0, 'may_delete preview should contain target-only QQ track');

  const deleteConfirmWithoutCookie = await postJson('/api/sync/confirm-deletions', {
    previewId: currentPreviewId,
    targets: ['qq'],
    operationIds: deleteIds,
    confirmed: true,
  });
  assert(deleteConfirmWithoutCookie.ok === false, 'delete confirmation should require connected QQ account');

  await fs.writeFile(path.join(tempRoot, 'data', 'qq.cookie'), 'uin=10001; qm_keyst=fixture', 'utf8');
  const deleteConfirm = await postJson('/api/sync/confirm-deletions', {
    previewId: currentPreviewId,
    targets: ['qq'],
    operationIds: deleteIds,
    confirmed: true,
  });
  assert(deleteConfirm.ok && deleteConfirm.data?.confirmationId, `track-bound delete confirmation should return confirmationId: ${JSON.stringify(deleteConfirm)}`);
  await fs.rm(path.join(tempRoot, 'data', 'qq.cookie'), { force: true });

  const realDeletionBlocked = await postJson('/api/sync/execute-deletions', {
    previewId: currentPreviewId,
    confirmationId: deleteConfirm.data.confirmationId,
    targets: ['qq'],
    operationIds: deleteIds,
    dryRun: false,
  });
  assert(realDeletionBlocked.ok === false, 'real deletions should be blocked when QQ credential is removed');

  const convergence = await postJson('/api/sync/convergence', {
    targets: ['qq'],
    refreshTarget: false,
  });
  assert(convergence.ok && convergence.data?.convergence, '/api/sync/convergence should return summary');

  console.log(JSON.stringify({
    ok: true,
    baseUrl,
    health: health.status,
    webpContentType: webpAsset.contentType,
    assets: fetchedAssets.length,
    qualitySummary: qualityAudit.data.summary,
    previewId: syncCheck.data.previewId,
    deleteConfirmationId: Boolean(deleteConfirm.data.confirmationId),
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    error: error?.message || String(error),
    stdout: tail(stdout),
    stderr: tail(stderr),
  }, null, 2));
  process.exitCode = 1;
} finally {
  child.kill();
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

async function seedReactAppFixtures(root) {
  const dataDir = path.join(root, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  const fetchedAt = new Date().toISOString();
  await fs.writeFile(path.join(dataDir, 'apple.json'), JSON.stringify({
    platform: 'apple',
    source: 'https://music.apple.com/cn/playlist/favorite-songs/pl.u-fixture',
    fetchedAt,
    skipped: false,
    tracks: [
      { id: 'a-1', title: 'Already There', artists: ['Alice'], album: 'Fixture', durationMs: 180000 },
      { id: 'a-2', title: 'New Day', artists: ['Bob'], album: 'Fixture', durationMs: 210000 },
      { id: 'a-3', title: 'Night Drive', artists: ['Carol'], album: 'Fixture', durationMs: 180000 },
    ],
  }), 'utf8');
  await fs.writeFile(path.join(dataDir, 'qq.json'), JSON.stringify({
    platform: 'qq',
    source: 'qq:201',
    playlistId: '201',
    fetchedAt,
    skipped: false,
    tracks: [
      {
        id: 'q-1', mid: 'mid-q1', title: 'Already There', artists: ['Alice'], album: 'Fixture', durationMs: 181000, songType: 0,
        raw: { status: 0, action: { switch: 24227599 }, file: { size_dolby: 12000000, size_flac: 30000000, size_320mp3: 9000000 } },
      },
      {
        id: 'q-2', mid: 'mid-q2', title: 'Old Target Only', artists: ['Dora'], album: 'Fixture', durationMs: 200000, songType: 0,
        raw: { status: 0, action: { switch: 24227599 }, file: { size_320mp3: 9000000 } },
      },
      {
        id: 'q-3', mid: 'mid-q3', title: 'Night Drive Acoustic', artists: ['Carol'], album: 'Fixture', durationMs: 190000, songType: 0,
        raw: { status: 0, action: { switch: 1 }, file: { size_128mp3: 0, size_320mp3: 0, size_flac: 0 } },
      },
    ],
  }), 'utf8');
}

async function markReactAddCandidates(root) {
  const previewPath = path.join(root, 'data', 'sync-preview.json');
  const preview = JSON.parse(await fs.readFile(previewPath, 'utf8'));
  const markedIds = [];
  for (const operation of preview.operations || []) {
    if (operation.action !== 'add' || operation.targetPlatform !== 'qq') continue;
    operation.status = 'needs_review';
    operation.resolvedTargetTrack = null;
    operation.targetTrack = null;
    operation.resolvedScore = 0.78;
    const candidate = {
      platform: 'qq',
      id: `cand-${operation.id}`,
      mid: `mid-${operation.id}`,
      title: `${operation.sourceTrack?.title || 'Track'} Candidate`,
      artist: operation.sourceTrack?.artist || 'Artist',
      artists: operation.sourceTrack?.artists || ['Artist'],
      album: 'Fixture Album',
      durationMs: operation.sourceTrack?.durationMs || 180000,
      isrc: null,
      songType: 0,
      audioQuality: { tier: 'flac', rank: 3, label: '无损', playable: true, hasFlac: true },
    };
    operation.candidateTrack = candidate;
    operation.alternatives = [{ ...candidate, id: `alt-${operation.id}`, mid: `mid-alt-${operation.id}` }];
    operation.resolution = { reason: 'low_confidence_target_match', message: 'Fixture candidate' };
    markedIds.push(operation.id);
    break;
  }
  assert(markedIds.length > 0, 'markReactAddCandidates should find at least one QQ add operation');
  await fs.writeFile(previewPath, JSON.stringify(preview, null, 2), 'utf8');
  return markedIds;
}

async function waitForServer() {
  const started = Date.now();
  while (Date.now() - started < 15000) {
    if (child.exitCode !== null) throw new Error(`Server exited early with ${child.exitCode}\n${tail(stderr || stdout)}`);
    try {
      const response = await fetch(`${baseUrl}/healthz`, { cache: 'no-store' });
      if (response.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server did not become ready\n${tail(stderr || stdout)}`);
}

async function fetchText(pathname) {
  const response = await fetch(`${baseUrl}${pathname}`, { cache: 'no-store' });
  return { status: response.status, contentType: response.headers.get('content-type') || '', body: await response.text() };
}

async function fetchJson(pathname) {
  const response = await fetch(`${baseUrl}${pathname}`, { cache: 'no-store' });
  return response.json();
}

async function postJson(pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return response.json();
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function readArg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] || '' : '';
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => resolve(a.port));
    });
  });
}

function tail(value) {
  return String(value || '').split(/\r?\n/u).filter(Boolean).slice(-25).join('\n');
}
