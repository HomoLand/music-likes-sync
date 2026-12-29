#!/usr/bin/env node

import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(readArg('--port') || process.env.PORT || 0) || await pickFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const browserPath = readArg('--browser') || process.env.MUSIC_LIKES_SYNC_BROWSER_PATH || findLocalBrowser();
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'music-likes-sync-react-ui-smoke-'));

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
    MUSIC_LIKES_SYNC_SCHEDULER_POLL_MS: '3600000',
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

let browser;
try {
  await waitForServer();
  browser = await chromium.launch(browserPath ? { executablePath: browserPath } : {});

  const results = [];
  await resetReactAppFixtures(tempRoot);
  results.push(await runViewportSmoke(browser, {
    name: 'desktop',
    viewport: { width: 1440, height: 1000 },
  }));
  await resetReactAppFixtures(tempRoot);
  results.push(await runViewportSmoke(browser, {
    name: 'mobile',
    viewport: { width: 390, height: 844 },
  }));

  console.log(JSON.stringify({
    ok: true,
    baseUrl,
    runtimeRoot: tempRoot,
    browser: browserPath || 'playwright-managed chromium',
    results,
  }, null, 2));
} finally {
  if (browser) await browser.close();
  child.kill();
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

async function runViewportSmoke(browserInstance, options) {
  const context = await browserInstance.newContext({
    viewport: options.viewport,
    deviceScaleFactor: options.name === 'mobile' ? 2 : 1,
  });
  await context.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
      configurable: true,
      get() { return this.__testPlaying !== true; },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get() { return this.__testCurrentTime || 0; },
      set(value) { this.__testCurrentTime = Number(value) || 0; },
    });
    HTMLMediaElement.prototype.play = function play() {
      this.__testPlaying = true;
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function pause() {
      this.__testPlaying = false;
    };
  });

  const page = await context.newPage();
  const problems = [];
  const apiCalls = new Set();
  const qrFixture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlS7gAAAABJRU5ErkJggg==';
  const syncModeLabel = (mode) => (
    mode === 'canonical_mirror'
      ? 'Apple Music → QQ 音乐（单向镜像）'
      : 'Apple Music ↔ QQ 音乐（双向只增）'
  );
  let activeSyncMode = 'union_convergence';

  await page.route('https://api.github.com/repos/HomoLand/music-likes-sync/releases/latest', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({
        tag_name: 'v0.3.0',
        html_url: 'https://github.com/HomoLand/music-likes-sync/releases/tag/v0.3.0',
      }),
    });
  });

  await page.route('**/api/app/state', async (route) => {
    try {
      const upstream = await route.fetch();
      const payload = await upstream.json();
      if (payload?.ok && payload?.data) {
        payload.data.syncMode = {
          id: activeSyncMode,
          label: syncModeLabel(activeSyncMode),
        };
      }
      await route.fulfill({
        status: upstream.status(),
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    } catch {
      await route.continue();
    }
  });

  await page.route('**/api/sync/mode', async (route) => {
    const body = route.request().postDataJSON() || {};
    const mode = body.mode === 'canonical_mirror' ? 'canonical_mirror' : 'union_convergence';
    activeSyncMode = mode;
    try {
      const upstream = await route.fetch();
      if (upstream.ok()) {
        const payload = await upstream.json();
        await route.fulfill({
          status: upstream.status(),
          contentType: 'application/json',
          body: JSON.stringify(payload),
        });
        return;
      }
    } catch {}
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          mode,
          syncMode: {
            id: mode,
            label: syncModeLabel(mode),
          },
        },
      }),
    });
  });

  await page.route('**/api/sync/preview*', async (route) => {
    const reqUrl = new URL(route.request().url());
    const target = reqUrl.searchParams.get('target') || '';
    try {
      const upstream = await route.fetch();
      const payload = await upstream.json();
      if (target && payload?.ok && payload?.data && Array.isArray(payload.data.items)) {
        payload.data.items = payload.data.items.filter((item) => (
          !item.targetPlatform || item.targetPlatform === target
        ));
      }
      await route.fulfill({
        status: upstream.status(),
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    } catch {
      await route.continue();
    }
  });

  await page.route('**/api/qq/qr/start', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        message: '请用手机 QQ 或微信扫码。',
        status: { code: 'waiting_for_scan', message: '等待手机确认。', done: false, waiting: true },
        qr: {
          key: 'fixture-qq-qr-session',
          images: { qq: qrFixture, wechat: qrFixture },
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
      }),
    });
  });

  await page.route('**/api/qq/qr/check', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        message: '等待手机确认。',
        status: { code: 'waiting_for_scan', message: '等待手机确认。', done: false, waiting: true },
      }),
    });
  });

  await page.route('**/api/sync/media', async (route) => {
    const body = route.request().postDataJSON() || {};
    const platform = body.role === 'source' ? 'apple' : 'qq';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          previewId: body.previewId,
          operationId: body.operationId,
          role: body.role,
          alternativeIndex: body.alternativeIndex ?? null,
          track: {
            platform,
            id: `${platform}-media-fixture`,
            title: 'Night Drive',
            artist: 'Carol',
            album: 'Fixture Album',
            durationMs: 180000,
            artworkUrl: `${baseUrl}/app/assets/music/platform-${platform}.webp`,
          },
          media: {
            artworkUrl: `${baseUrl}/app/assets/music/platform-${platform}.webp`,
            previewUrl: 'https://audio.example.test/preview.mp3',
            playable: true,
            reason: '',
            expiresAt: '2099-01-01T00:00:00.000Z',
            maxPreviewSeconds: 30,
            alignment: body.alignWithSource ? {
              status: 'aligned',
              method: 'chromaprint',
              confidence: 0.96,
              offsetFromSourceSeconds: 44.954,
              sourceStartSeconds: 0,
              targetStartSeconds: 44.954,
              overlapSeconds: 87.31,
              maxPreviewSeconds: 30,
              reason: '',
            } : null,
          },
        },
        warnings: [],
      }),
    });
  });

  page.on('pageerror', (error) => { problems.push(`pageerror: ${error.message}`); });
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`http ${response.status()}: ${response.url()}`);
  });
  page.on('request', (request) => {
    try {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith('/api/')) apiCalls.add(pathname);
    } catch {}
  });

  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await expectVisible(page, '[data-testid="react-app-shell"]', 'React V3 shell');
    const navCount = await page.locator('aside nav button').count();
    assert(navCount === 4, `V3 React app should expose exactly 4 navigation items, got ${navCount}`);
    await expectVisible(page, '[data-testid="react-sync-center"]', 'Sync Center screen');
    await expectVisibleText(page, '双向红心', 'Bidirectional sync mode indicator');
    await expectVisibleText(page, 'ET5T 高音质占比', 'ET5T quality summary bar');
    await assertNoHorizontalOverflow(page, 'sync center');

    // Empty-preview fresh-install guard: entering Review before sync check must NOT trigger render loop
    await page.getByTestId('react-nav-preview').click();
    await expectVisible(page, '[data-testid="react-review-screen"]', 'Empty Review screen before sync check');
    await assertNoHorizontalOverflow(page, 'empty review screen');

    // Screen 3: Connect Platforms (pure-HTTP QR + Apple Token, zero browser login buttons)
    await page.getByTestId('react-nav-connect').click();
    await expectVisible(page, '[data-testid="react-connect-screen"]', 'Connect screen');
    await expectVisible(page, '[data-testid="react-apple-token-open"]', 'Apple Token action');
    assert(
      await page.getByTestId('react-apple-connect').count() === 0,
      'V3 Connect screen must NOT render legacy Apple browser connect button',
    );
    await expectVisible(page, '[data-testid="react-qq-login"]', 'QQ QR login action');
    await expectVisible(page, '[data-testid="apple-storefront-badge"]', 'Apple storefront badge');
    await assertNoHorizontalOverflow(page, 'connect screen');

    await page.getByTestId('react-apple-token-open').click();
    await expectVisibleText(page, 'copy(MusicKit.getInstance().musicUserToken)', 'Apple Token copy snippet');
    await page.getByRole('button', { name: '关闭' }).first().click();

    await page.getByTestId('react-qq-login').click();
    await expectVisible(page, '.qr-frame img', 'QQ QR image');
    await expectVisibleText(page, '微信扫码', 'WeChat QR switch');
    await assertNoHorizontalOverflow(page, 'QQ QR dialog');
    await page.getByRole('button', { name: '关闭' }).first().click();

    // Screen 1 -> Generate preview -> Screen 2: Review Queue & Quality Audit (bidirectional mode)
    await page.getByTestId('react-nav-overview').click();
    const syncCheck = waitForApi(page, '/api/sync/check');
    await page.getByTestId('react-run-sync-check').click();
    await syncCheck;
    await expectVisible(page, '[data-testid="react-review-screen"]', 'Review Queue screen');
    await expectVisible(page, '[data-testid="react-preview-list"]', 'Preview track list');
    await expectVisibleText(page, 'Apple → QQ', 'Direction badge Apple → QQ');
    await expectVisibleText(page, 'QQ → Apple', 'Direction badge QQ → Apple');
    await assertNoHorizontalOverflow(page, 'review queue');

    // Verify server-backed target filter on will_add if direction filter pill is visible
    const qqToAppleFilter = page.locator('[data-testid="react-review-screen"]').getByRole('button', { name: 'QQ → Apple' }).first();
    if (await qqToAppleFilter.isVisible().catch(() => false)) {
      const targetFilterResp = page.waitForResponse((response) => {
        try {
          const u = new URL(response.url());
          return u.pathname === '/api/sync/preview' && u.searchParams.get('target') === 'apple' && response.status() < 500;
        } catch {
          return false;
        }
      }, { timeout: 15000 });
      await qqToAppleFilter.click();
      await targetFilterResp;
    }

    // Click-to-play A/B audio alignment (must NOT autoplay or fire /api/sync/media before user clicks play)
    const reviewTab = page.getByTestId('react-preview-bucket-needs_confirmation');
    await reviewTab.click();
    await expectVisible(page, '[data-testid="react-version-audition"]', 'Version audition panel');
    if (options.name === 'mobile') {
      await page.getByTestId('react-preview-item').first().click();
    }
    const playButtons = page.locator('[data-testid="react-version-audition"] .audition-play');
    if ((await playButtons.count()) >= 2) {
      const firstMedia = waitForApi(page, '/api/sync/media');
      await playButtons.nth(0).click();
      await firstMedia;
      const audioEl = page.locator('[data-testid="react-version-audition"] audio');
      await audioEl.evaluate((a) => { a.currentTime = 8; });
      const alignedMedia = page.waitForResponse((res) => (
        new URL(res.url()).pathname === '/api/sync/media' && res.request().postDataJSON()?.alignWithSource === true
      ));
      await playButtons.nth(1).click();
      await alignedMedia;
      const alignedPos = await audioEl.evaluate((a) => a.currentTime);
      assert(Math.abs(alignedPos - 52.954) < 0.01, `aligned A/B switch should seek to ~52.954s, got ${alignedPos}`);
    }
    if (options.name === 'mobile') {
      const closeBtn = page.locator('[data-testid="react-version-audition"] .inspector-close-mobile');
      if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
    }

    // Quality Audit Tab
    const qualityResp = waitForApi(page, '/api/quality/audit');
    await page.getByTestId('react-preview-bucket-quality_audit').click();
    await qualityResp;
    await expectVisibleText(page, 'ET5T 车机音质体检', 'Quality audit heading');
    await expectVisibleText(page, '无版权 / 灰歌', 'Grey tracks column');
    await assertNoHorizontalOverflow(page, 'quality audit');

    // Screen 4: Automation & Settings (mode switcher, Bark, AI, Backup, Update)
    await page.getByTestId('react-nav-settings').click();
    await expectVisible(page, '[data-testid="react-settings-screen"]', 'Settings screen');
    await expectVisible(page, '[data-testid="sync-mode-union"]', 'Union bidirectional mode card');
    await expectVisible(page, '[data-testid="sync-mode-canonical"]', 'Canonical mirror mode card');
    await expectVisibleText(page, 'Bark 推送通知', 'Bark section');
    await expectVisibleText(page, 'AI 审校模型', 'AI Provider section');
    await expectVisibleText(page, '删前恢复点与系统信息', 'Backup & About section');
    await page.getByRole('button', { name: '检查更新' }).click();
    await expectVisibleText(page, '发现新版本 v0.3.0', 'Release update check');
    await assertNoHorizontalOverflow(page, 'settings screen');

    // Switch to canonical_mirror and verify may_delete pagination + modal confirmation (no English typing!)
    const modeSwitchResp = waitForApi(page, '/api/sync/mode');
    await page.getByTestId('sync-mode-canonical').click();
    await modeSwitchResp;
    await page.getByTestId('react-nav-overview').click();
    await expectVisibleText(page, '单向镜像', 'Canonical mirror mode indicator');
    const canonicalCheck = waitForApi(page, '/api/sync/check');
    await page.getByTestId('react-run-sync-check').click();
    await canonicalCheck;
    await expectVisible(page, '[data-testid="react-review-screen"]', 'Review Queue screen (canonical)');

    const deleteResp = page.waitForResponse((response) => {
      try {
        const u = new URL(response.url());
        return u.pathname === '/api/sync/preview' && u.searchParams.get('bucket') === 'may_delete' && response.status() < 500;
      } catch {
        return false;
      }
    }, { timeout: 15000 });
    await page.getByTestId('react-preview-bucket-may_delete').click();
    await deleteResp;
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="react-preview-item"]').length === 30, null, { timeout: 10000 });
    const firstDeleteCount = await page.getByTestId('react-preview-item').count();
    assert(firstDeleteCount === 30, `may_delete should load 30 items initially, got ${firstDeleteCount}`);
    const loadMoreResp = waitForApi(page, '/api/sync/preview');
    await page.getByTestId('react-preview-load-more').click();
    await loadMoreResp;
    await page.waitForFunction((prev) => document.querySelectorAll('[data-testid="react-preview-item"]').length > prev, firstDeleteCount);
    const paginatedCount = await page.getByTestId('react-preview-item').count();

    await page.locator('[data-testid="react-preview-item"] .row-checkbox').first().click();
    await page.getByTestId('react-open-delete-modal').click();
    await expectVisible(page, '[data-testid="react-confirm-delete-modal"]', 'Delete confirmation modal');
    await page.getByTestId('react-confirm-delete-modal').getByRole('button', { name: '取消', exact: true }).click();

    assert(problems.length === 0, `browser problems:\n${problems.join('\n')}`);
    return {
      name: options.name,
      viewport: options.viewport,
      navItems: navCount,
      paginatedDeleteItems: paginatedCount,
      apiCalls: [...apiCalls].sort(),
      horizontalOverflowPx: await horizontalOverflow(page),
    };
  } finally {
    await context.close();
  }
}

function waitForApi(page, pathname) {
  return page.waitForResponse((response) => {
    try {
      return new URL(response.url()).pathname === pathname && response.status() < 500;
    } catch {
      return false;
    }
  }, { timeout: 15000 });
}

async function expectVisible(page, selector, label) {
  const loc = page.locator(selector).first();
  await loc.waitFor({ state: 'visible', timeout: 15000 });
  assert(await loc.isVisible(), `${label} should be visible`);
}

async function expectVisibleText(page, text, label) {
  const loc = page.getByText(text, { exact: false }).first();
  await loc.waitFor({ state: 'visible', timeout: 15000 });
  assert(await loc.isVisible(), `${label} should be visible`);
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await horizontalOverflow(page);
  assert(overflow <= 1, `${label} overflowed horizontally by ${overflow}px`);
}

async function horizontalOverflow(page) {
  return page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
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

async function seedReactAppFixtures(root) {
  const dataDir = path.join(root, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  const fetchedAt = new Date().toISOString();
  await fs.writeFile(path.join(dataDir, 'apple.token'), 'fixture', 'utf8');
  await fs.writeFile(path.join(dataDir, 'apple-health.json'), JSON.stringify({
    status: 'ready',
    checkedAt: fetchedAt,
    storefront: 'us',
    error: '',
  }), 'utf8');
  await fs.writeFile(path.join(dataDir, 'qq.cookie'), 'uin=10001; qm_keyst=fixture', 'utf8');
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
        raw: { status: 0, action: { switch: 24227599 }, file: { size_dolby: 12000000, size_flac: 30000000 } },
      },
      {
        id: 'q-2', mid: 'mid-q2', title: 'Old Target Only', artists: ['Dora'], album: 'Fixture', durationMs: 200000, songType: 0,
        raw: { status: 0, action: { switch: 24227599 }, file: { size_320mp3: 9000000 } },
      },
      {
        id: 'q-3', mid: 'mid-q3', title: 'Night Drive Acoustic', artists: ['Carol'], album: 'Fixture', durationMs: 190000, songType: 0,
        raw: { status: 0, action: { switch: 1 }, file: { size_128mp3: 0, size_320mp3: 0, size_flac: 0 } },
      },
      ...Array.from({ length: 35 }, (_, i) => ({
        id: `q-page-${i}`, mid: `mid-page-${i}`, title: `QQ Page Fixture ${i}`, artists: ['Page Artist'], album: 'Fixture', durationMs: 210000 + i, songType: 0,
        raw: { status: 0, action: { switch: 24227599 }, file: { size_flac: 28000000 } },
      })),
    ],
  }), 'utf8');
}

async function resetReactAppFixtures(root) {
  await fs.rm(path.join(root, 'data'), { recursive: true, force: true });
  await seedReactAppFixtures(root);
}

function findLocalBrowser() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fsSync.existsSync(p)) || '';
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

function readArg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] || '' : '';
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function tail(value) {
  return String(value || '').split(/\r?\n/u).filter(Boolean).slice(-25).join('\n');
}
