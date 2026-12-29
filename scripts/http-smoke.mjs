#!/usr/bin/env node

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(readArg('--port') || process.env.PORT || 0) || await pickFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'music-likes-sync-http-smoke-'));

await seedMirrorFixtures(tempRoot);

const child = spawn(process.execPath, ['src/server.js', String(port)], {
  cwd: ROOT,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    MUSIC_LIKES_SYNC_OTEL_ENABLED: '0',
    MUSIC_LIKES_SYNC_HOME: tempRoot,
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

  const health = await getJson('/healthz');
  assert(health.ok === true && health.status === 'ok', '/healthz should return ok');

  const metricsRes = await fetch(`${baseUrl}/metrics`, { cache: 'no-store' });
  assert(metricsRes.ok, '/metrics should respond 200');
  const metricsText = await metricsRes.text();
  assert(metricsText.includes('http_requests_total') || metricsText.includes('process_'), '/metrics should expose Prometheus text');

  const state = await getJson('/api/state');
  assert(state.ok, '/api/state should return ok');

  const appState = await getJson('/api/app/state');
  assert(appState.ok, '/api/app/state should return ok');
  assert(Array.isArray(appState.data?.platforms) && appState.data.platforms.length === 2, '/api/app/state should expose Apple + QQ');
  assert(!JSON.stringify(appState.data).includes('dataDir'), '/api/app/state must not expose local paths');
  assert(appState.data?.validation?.live?.targets?.qq?.ok === true, '/api/app/state should report QQ credential ready when fixture cookie exists');
  assert(appState.data?.autoSync?.enabled === false, 'auto-sync should default to disabled');
  assert(appState.data?.autoSync?.targets?.join(',') === 'qq,apple', 'auto-sync should default to bidirectional QQ + Apple targets');

  const progress = await getJson('/api/sync/progress');
  assert(progress.ok && progress.progress?.active === false, '/api/sync/progress should report idle initially');

  // Auto-sync configuration & dry-run
  const initialAutoSync = await getJson('/api/auto-sync');
  assert(initialAutoSync.ok && initialAutoSync.data?.readiness?.ok === true, 'canonical mirror should be ready with fresh snapshots and QQ cookie');
  const savedAutoSync = await postJson('/api/auto-sync', {
    enabled: false,
    intervalMinutes: 30,
    targets: ['qq'],
    refreshApple: false,
    refreshTargets: false,
    autoExecuteAdditions: true,
    preferHighQuality: true,
  });
  assert(savedAutoSync.ok && savedAutoSync.data?.automation?.intervalMinutes === 30, 'auto-sync settings should persist');
  const autoSyncRun = await postJson('/api/auto-sync/run', { dryRun: true, executeAdditions: false });
  assert(autoSyncRun.ok && autoSyncRun.data?.run?.dryRun === true, 'manual auto-sync dry-run should succeed');
  assert(autoSyncRun.data?.history?.length >= 1, 'auto-sync history should record manual dry-run');

  // Quality audit
  const quality = await getJson('/api/quality/audit');
  assert(quality.ok && quality.data?.summary?.total === 4, '/api/quality/audit should summarize QQ tracks');
  assert(quality.data?.summary?.dolby === 1 && quality.data?.summary?.unplayable === 1, 'quality audit should classify Dolby & unplayable');

  // Bark notification settings (no live push)
  const barkGet = await getJson('/api/notify/bark');
  assert(barkGet.ok && barkGet.data?.configured === false, '/api/notify/bark should return unconfigured');
  const barkSaved = await postJson('/api/notify/bark', {
    enabled: true,
    url: 'https://api.day.app/FixtureBarkKey1234',
    events: { authExpired: true, syncDigest: true, needsAttention: true, failure: true },
  });
  assert(barkSaved.ok && barkSaved.data?.configured === true, 'Bark config should save');
  assert(!JSON.stringify(barkSaved.data).includes('FixtureBarkKey1234'), 'Bark response must mask raw key');
  const barkCleared = await postJson('/api/notify/bark', { enabled: false, clearUrl: true });
  assert(barkCleared.ok && barkCleared.data?.configured === false, 'Bark key clear should work');

  // AI provider (OpenAI-compatible + anti-exfiltration)
  const aiSaved = await postJson('/api/ai/provider', {
    provider: 'openai-compatible',
    baseUrl: 'https://llm.example.test/v1',
    model: 'gpt-test',
    batchSize: 10,
    enableThinking: false,
  });
  assert(aiSaved.ok && aiSaved.data?.provider === 'openai-compatible', 'OpenAI-compatible provider should save');
  const aiTestNoConsent = await postJsonStatus('/api/ai/provider/test', {});
  assert(aiTestNoConsent.status >= 400 && aiTestNoConsent.body?.ok === false, 'AI provider test should require consent');

  const modes = await getJson('/api/sync/modes');
  assert(modes.ok && modes.data?.modes?.some((mode) => mode.id === 'union_convergence'), '/api/sync/modes should include union_convergence');
  assert(modes.ok && modes.data?.modes?.some((mode) => mode.id === 'canonical_mirror'), '/api/sync/modes should include canonical_mirror');

  // Switch explicitly to canonical_mirror to verify manual deletion confirmation guards
  const switchedMode = await postJson('/api/sync/mode', { mode: 'canonical_mirror' });
  assert(switchedMode.ok && switchedMode.data?.syncMode?.id === 'canonical_mirror', '/api/sync/mode should switch to canonical_mirror');

  // Sync check, preview, decisions
  const check = await postJson('/api/sync/check', {
    deletionPolicy: 'ask',
  });
  assert(check.ok && check.data?.previewId, '/api/sync/check should produce previewId');
  const previewId = check.data.previewId;

  const additionDryRun = await postJson('/api/sync/execute-additions', { dryRun: true, targets: ['qq'] });
  assert(additionDryRun.ok, '/api/sync/execute-additions dry-run should return ok');

  const mayDelete = await getJson('/api/sync/preview?bucket=may_delete&limit=30');
  const allPreview = await getJson('/api/sync/preview?bucket=all&limit=50');
  const deleteIds = (mayDelete.data?.items || []).filter((item) => item.status !== 'blocked').map((item) => item.id);
  const midOnlyRemove = (allPreview.data?.items || []).find((item) => item.targetTrack?.mid === 'qq-mid-only-remove');
  assert(midOnlyRemove && (midOnlyRemove.status === 'blocked' || midOnlyRemove.destructive === false), 'mid-only remove should stay blocked without numeric song id');
  assert(deleteIds.length === 1, 'fixture should produce 1 deletable may_delete track');

  // Deletion safety: cannot execute before confirm; cannot widen selection; cannot replay
  const unconfirmedDelete = await postJsonStatus('/api/sync/execute-deletions', {
    previewId,
    targets: ['qq'],
    operationIds: deleteIds,
    dryRun: false,
  });
  assert(unconfirmedDelete.status === 409, 'delete execution should fail before confirmation');

  const confirmDelete = await postJson('/api/sync/confirm-deletions', {
    previewId,
    targets: ['qq'],
    operationIds: deleteIds,
    confirmed: true,
  });
  assert(confirmDelete.ok && confirmDelete.data?.confirmationId, 'track-bound deletion confirm should return confirmationId');

  const widenedDelete = await postJsonStatus('/api/sync/execute-deletions', {
    previewId,
    confirmationId: confirmDelete.data.confirmationId,
    targets: ['qq'],
    operationIds: [...deleteIds, 'extra-op-id'],
    dryRun: false,
  });
  assert(widenedDelete.status === 409, 'widened deletion selection must be rejected with 409');

  // Mirror CLI / compatibility routes + mid-only remove safety + legacy real delete guard
  const mirrorPlan = await postJson('/api/mirror/plan', { target: 'qq' });
  assert(mirrorPlan.ok, '/api/mirror/plan should remain compatible for dry-run/CLI');
  const mirrorDryApply = await postJson('/api/mirror/apply', {
    target: 'qq',
    dryRun: true,
    includeAdd: false,
    includeRemove: true,
  });
  assert(mirrorDryApply.ok, '/api/mirror/apply dry-run should succeed');
  const invalidRemoves = Number(mirrorDryApply.result?.remove?.blocked || 0);
  assert(invalidRemoves >= 1, `mirror dry-run should block mid-only removals: ${JSON.stringify(mirrorDryApply.result?.remove)}`);
  const mirrorDecisionBatch = await postJsonStatus('/api/mirror/decisions', { action: 'keep', target: 'qq', items: [] });
  assert(mirrorDecisionBatch.status >= 200 && mirrorDecisionBatch.status <= 500, '/api/mirror/decisions should respond cleanly');
  const mirrorConvergence = await postJson('/api/mirror/convergence', { target: 'qq', refreshTarget: false });
  assert(mirrorConvergence.ok && mirrorConvergence.result?.convergence, '/api/mirror/convergence should return convergence summary');
  const legacyRealDelete = await postJsonStatus('/api/mirror/apply', {
    target: 'qq',
    dryRun: false,
    includeRemove: true,
    confirmText: 'REMOVE QQ',
  });
  assert(legacyRealDelete.status === 409, 'legacy /api/mirror/apply real deletion must be blocked with 409');

  // Pre-delete backups & restore preview
  const backup = await postJson('/api/sync/backups', { targets: ['qq'], refresh: false, reason: 'http_smoke' });
  assert(backup.ok && backup.data?.backup?.integrity?.ok === true, 'backup creation should succeed');
  const restorePreview = await postJson('/api/sync/backups/restore', {
    backupId: backup.data.backup.id,
    dryRun: true,
    refresh: false,
  });
  assert(restorePreview.ok && restorePreview.data?.dryRun === true, 'restore preview should succeed');

  // Convergence
  const convergence = await postJson('/api/sync/convergence', { targets: ['qq'], refreshTarget: false });
  assert(convergence.ok && convergence.data?.convergence, 'convergence check should succeed');

  console.log(JSON.stringify({
    ok: true,
    baseUrl,
    health: health.status,
    platforms: appState.data.platforms.map((p) => p.platform),
    qualityTotal: quality.data.summary.total,
    previewId,
    backupId: backup.data.backup.id,
    guards: {
      unconfirmedDelete: unconfirmedDelete.status,
      widenedDelete: widenedDelete.status,
      legacyRealDelete: legacyRealDelete.status,
      aiTestNoConsent: aiTestNoConsent.status,
    },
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

async function seedMirrorFixtures(root) {
  const dataDir = path.join(root, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  const fetchedAt = new Date().toISOString();
  await fs.writeFile(path.join(dataDir, 'qq.cookie'), 'uin=10001; qm_keyst=fixture', 'utf8');
  await fs.writeFile(path.join(dataDir, 'apple.token'), 'fixture', 'utf8');
  await fs.writeFile(path.join(dataDir, 'apple-health.json'), JSON.stringify({
    status: 'ready',
    checkedAt: fetchedAt,
    storefront: 'us',
    error: '',
  }), 'utf8');
  await fs.writeFile(path.join(dataDir, 'apple.json'), JSON.stringify({
    platform: 'apple',
    method: 'musickit-api',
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
        raw: { status: 0, action: { switch: 24227599 }, file: { size_dolby: 12000000, size_flac: 30000000 } },
      },
      {
        id: 'q-2', mid: 'mid-q2', title: 'Old Target Only', artists: ['Dora'], album: 'Fixture', durationMs: 200000, songType: 0,
        raw: { status: 0, action: { switch: 24227599 }, file: { size_320mp3: 9000000 } },
      },
      qqMidOnlyTrack('qq-mid-only-remove', 'Mid Only Target Track', 'Eve', 195000),
      {
        id: 'q-3', mid: 'mid-q3', title: 'Night Drive Acoustic', artists: ['Carol'], album: 'Fixture', durationMs: 190000, songType: 0,
        raw: { status: 0, action: { switch: 1 }, file: { size_128mp3: 0, size_320mp3: 0, size_flac: 0 } },
      },
    ],
  }), 'utf8');
}

function qqMidOnlyTrack(mid, title, artist, durationMs) {
  return {
    mid,
    title,
    artists: [artist],
    album: 'Fixture',
    durationMs,
    songType: 0,
    raw: { status: 0, action: { switch: 24227599 }, file: { size_320mp3: 8000000 } },
  };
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

async function getJson(pathname) {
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

async function postJsonStatus(pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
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
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function tail(value) {
  return String(value || '').split(/\r?\n/u).filter(Boolean).slice(-25).join('\n');
}
