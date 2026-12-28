import path from 'node:path';
import { DATA_DIR, readJsonIfExists, readTextIfExists, writeJson, writeText } from './utils.js';

export const barkConfig = path.join(DATA_DIR, 'bark.json');
export const barkUrl = path.join(DATA_DIR, 'bark.url');
const eventNames = ['authExpired', 'syncDigest', 'needsAttention', 'failure'];
const cooldownMs = 12 * 3600000;

function normalize(config = {}) {
  return {
    enabled: config.enabled === true,
    events: Object.fromEntries(eventNames.map((key) => [key, config.events?.[key] !== false])),
    group: String(config.group ?? 'Music Likes Sync').slice(0, 80),
    sound: String(config.sound || '').slice(0, 40),
    lastSentAt: config.lastSentAt || '', lastError: config.lastError || '', cooldowns: config.cooldowns || {},
  };
}

function parseEndpoint(value) {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.pathname.slice(1)) {
    throw Object.assign(new Error('Bark 地址必须是含设备密钥的 HTTPS 地址。'), { httpStatus: 400 });
  }
  return url;
}

async function settings() {
  const config = normalize(await readJsonIfExists(barkConfig) || {});
  const value = (process.env.BARK_URL || await readTextIfExists(barkUrl) || '').trim();
  return { config, url: value ? parseEndpoint(value) : null };
}

export async function getBark() {
  const { config, url } = await settings();
  const key = url?.pathname.split('/').filter(Boolean).at(-1) || '';
  const mask = key.length > 5 ? `${key.slice(0, 2)}****${key.slice(-2)}` : '****';
  return {
    ...config, configured: Boolean(url), maskedUrl: url ? `${url.origin}/${mask}` : '',
    events: { ...config.events, syncAdded: config.events.syncDigest, syncFailed: config.events.failure },
  };
}

export async function saveBark(input = {}) {
  const current = normalize(await readJsonIfExists(barkConfig) || {});
  if (input.clearUrl === true) await writeText(barkUrl, '');
  else if (input.url?.trim()) await writeText(barkUrl, parseEndpoint(input.url.trim()).href);
  await writeJson(barkConfig, normalize({
    ...current, enabled: input.enabled ?? current.enabled, group: input.group ?? current.group,
    sound: input.sound ?? current.sound,
    events: {
      ...current.events, ...input.events,
      syncDigest: input.events?.syncDigest ?? input.events?.syncAdded ?? current.events.syncDigest,
      failure: input.events?.failure ?? input.events?.syncFailed ?? current.events.failure,
    },
  }));
  return getBark();
}

async function deliver(url, config, title, body, route) {
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/+$/, '');
  try {
    const response = await fetch(url.href, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, body, group: config.group, sound: config.sound || undefined, url: base ? `${base}/#/${route}` : undefined }),
    });
    if (!response.ok || Number((await response.json()).code) !== 200) throw new Error();
    config.lastSentAt = new Date().toISOString();
    config.lastError = '';
    return true;
  } catch {
    config.lastError = 'Bark 发送失败，请检查网络和设备地址。';
    return false;
  }
}

export async function testBark() {
  const { config, url } = await settings();
  if (!url) throw Object.assign(new Error('请先配置 Bark 地址。'), { httpStatus: 400 });
  const sent = await deliver(url, config, 'Music Likes Sync', '测试通知', 'connect');
  await writeJson(barkConfig, config);
  if (!sent) throw Object.assign(new Error(config.lastError), { httpStatus: 502 });
  return getBark();
}

export async function notifyAutoSync(run, health) {
  const { config, url } = await settings();
  if (!url || !config.enabled || run.status === 'skipped') return;
  async function alert(event, key, title, body, route) {
    if (!config.events[event] || (key && Date.now() - Date.parse(config.cooldowns[key]) < cooldownMs)) return;
    if (await deliver(url, config, title, body, route) && key) config.cooldowns[key] = config.lastSentAt;
  }
  for (const [platform, label] of [['apple', 'Apple Music'], ['qq', 'QQ 音乐']]) {
    const key = `auth_expired:${platform}`;
    if (health[platform] === 'ready') delete config.cooldowns[key];
    if (['expired', 'missing'].includes(health[platform])) await alert('authExpired', key, `${label} 登录失效`, '请重新连接后继续同步。', 'connect');
  }
  if (['failed', 'partial'].includes(run.status)) {
    await alert('failure', 'sync_failure', '自动同步未完成', '请查看最近同步记录和平台状态。', 'review');
  } else if (!run.error) delete config.cooldowns.sync_failure;
  if (!run.dryRun && run.additions.succeeded) await alert('syncDigest', '', 'QQ 音乐同步摘要', run.message, 'review');
  const reviews = run.preview.needsConfirmation || 0;
  const signals = run.deletionSignals || 0;
  if (reviews || signals) {
    await alert('needsAttention', 'review', '同步需要确认', `${reviews} 首待复核，${signals} 条取消红心信号，未自动删除。`, 'review');
  } else if (run.preview.previewId) delete config.cooldowns.review;
  await writeJson(barkConfig, config);
}
