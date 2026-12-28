const DEFAULT_PROVIDER = 'deepseek';
const DEFAULT_MODEL = 'deepseek-v4-pro';
const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_BATCH_SIZE = 12;

export function resolveAiProviderConfig(options = {}, env = process.env) {
  const provider = clean(options.provider || env.MUSIC_LIKES_SYNC_AI_PROVIDER || env.AI_PROVIDER || (env.OPENAI_API_KEY ? 'openai' : DEFAULT_PROVIDER)).toLowerCase();
  const openai = provider === 'openai';
  const model = clean(options.model || env.AI_MODEL || (openai ? env.OPENAI_MODEL || 'gpt-4o-mini' : env.DEEPSEEK_MODEL || DEFAULT_MODEL));
  const envBaseUrl = clean(env.AI_BASE_URL || (openai ? env.OPENAI_BASE_URL || 'https://api.openai.com/v1' : env.DEEPSEEK_BASE_URL || DEFAULT_BASE_URL)).replace(/\/+$/g, '');
  const baseUrl = clean(options.baseUrl || envBaseUrl).replace(/\/+$/g, '');
  const endpoint = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
  if (!endpoint || !['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw Object.assign(new Error('AI 服务地址无效，请使用不含密钥的 HTTP(S) 地址。'), { httpStatus: 400 });
  }
  const envKey = clean(env.AI_API_KEY || env.OPENAI_API_KEY || env.DEEPSEEK_API_KEY || '');
  const apiKey = options.apiKey !== undefined
    ? clean(options.apiKey)
    : (baseUrl === envBaseUrl ? envKey : '');
  const batchSize = clampInteger(options.batchSize || env.MUSIC_LIKES_SYNC_AI_BATCH_SIZE || DEFAULT_BATCH_SIZE, 1, 50);
  return {
    provider,
    model,
    baseUrl,
    apiKey,
    hasApiKey: Boolean(apiKey),
    enableThinking: options.enableThinking === undefined ? provider === 'deepseek' : options.enableThinking === true,
    batchSize,
  };
}

export function sanitizeAiProviderConfig(config = {}) {
  return {
    provider: clean(config.provider || DEFAULT_PROVIDER),
    model: clean(config.model || DEFAULT_MODEL),
    baseUrl: clean(config.baseUrl || DEFAULT_BASE_URL),
    hasApiKey: Boolean(config.hasApiKey || config.apiKey),
    enableThinking: Boolean(config.enableThinking),
    batchSize: clampInteger(config.batchSize || DEFAULT_BATCH_SIZE, 1, 50),
  };
}

export function buildAiProviderState(input = {}, env = process.env, now = new Date().toISOString()) {
  const resolved = resolveAiProviderConfig(input, env);
  return {
    version: 1,
    updatedAt: now,
    provider: resolved.provider,
    model: resolved.model,
    baseUrl: resolved.baseUrl,
    batchSize: resolved.batchSize,
    enableThinking: resolved.enableThinking,
    hasEnvKey: Boolean(resolveAiProviderConfig({}, env).apiKey),
  };
}

export async function requestAiJson(options = {}) {
  const config = resolveAiProviderConfig(options.providerConfig || options, options.env || process.env);
  if (!config.apiKey) {
    throw new Error('Missing AI provider API key. Set DEEPSEEK_API_KEY or pass an explicit local key.');
  }

  const body = {
    model: config.model,
    messages: options.messages || [],
    response_format: { type: 'json_object' },
    max_tokens: Number(options.maxTokens || 12000),
    ...(config.provider === 'deepseek' || config.enableThinking === true ? {
      reasoning_effort: options.reasoningEffort || 'high',
      thinking: { type: options.thinking === false || !config.enableThinking ? 'disabled' : 'enabled' },
    } : {}),
  };

  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = clampInteger(options.timeoutMs || process.env.MUSIC_LIKES_SYNC_AI_TIMEOUT_MS || 180000, 1000, 300000);
  const maxAttempts = clampInteger(options.maxAttempts || 2, 1, 3);
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchImpl(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      const payload = parseJsonOrNull(text);
      if (!response.ok) {
        const message = response.status === 400 ? 'invalid request' : `HTTP ${response.status}`;
        lastError = new Error(`AI provider request failed: ${message}`);
        if (!isTransientAiStatus(response.status)) {
          lastError.retryable = false;
          throw lastError;
        }
        if (attempt === maxAttempts) throw lastError;
      } else {
        const content = payload?.choices?.[0]?.message?.content || '';
        if (typeof content === 'string' && config.apiKey.length >= 6 && content.includes(config.apiKey)) {
          lastError = Object.assign(new Error('AI provider returned sensitive content.'), { retryable: false });
          throw lastError;
        }
        if (!content.trim()) {
          lastError = new Error('AI provider returned an empty response.');
        } else {
          try {
            return {
              provider: config.provider,
              model: config.model,
              usage: payload?.usage ? Object.fromEntries(Object.entries(payload.usage).filter(([key, value]) => /_tokens$/.test(key) && Number.isFinite(value))) : null,
              content,
              json: JSON.parse(content),
            };
          } catch (error) {
            lastError = new Error('AI provider JSON parse failed.');
          }
        }
        if (attempt === maxAttempts) throw lastError;
      }
    } catch (error) {
      if (lastError !== error) lastError = Object.assign(new Error('AI provider request failed.'), { name: error?.name });
      if (lastError.retryable === false || attempt === maxAttempts) {
        if (lastError.name === 'TimeoutError' || lastError.name === 'AbortError') {
          throw new Error(`AI provider request timed out after ${timeoutMs} ms.`);
        }
        throw lastError;
      }
    }
    await delay(Math.min(5000, attempt * 1500));
  }
  throw lastError || new Error('AI provider request failed.');
}

function isTransientAiStatus(status) {
  const code = Number(status || 0);
  return code === 408 || code === 409 || code === 429 || code >= 500;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function testAiProviderJson(options = {}) {
  const env = options.env || process.env;
  const saved = resolveAiProviderConfig(options.savedConfig || {}, env);
  const requested = options.providerConfig || options;
  const explicitKey = clean(options.apiKey || requested.apiKey);
  const config = resolveAiProviderConfig({
    ...saved, ...requested,
    enableThinking: requested.enableThinking ?? (requested.provider && requested.provider !== saved.provider ? undefined : saved.enableThinking),
    baseUrl: options.baseUrl || requested.baseUrl || saved.baseUrl,
    apiKey: explicitKey || saved.apiKey,
  }, env);
  if (config.baseUrl !== saved.baseUrl && (!explicitKey || (!options.apiKey && explicitKey === saved.apiKey))) {
    throw Object.assign(new Error('更改 AI 服务地址后请先保存配置，或显式提供新的 API Key。'), { httpStatus: 400 });
  }
  const startedAt = options.now || new Date().toISOString();
  const response = await requestAiJson({
    providerConfig: config,
    messages: [
      {
        role: 'system',
        content: 'Return strict JSON only. Do not include prose.',
      },
      {
        role: 'user',
        content: JSON.stringify({
          task: 'provider_health_check',
          required_json: {
            ok: true,
            capability: 'json_object',
          },
        }),
      },
    ],
    maxTokens: 300,
    reasoningEffort: 'low',
    thinking: false,
    fetchImpl: options.fetchImpl,
  });
  const ok = response.json?.ok === true && response.json?.capability === 'json_object';
  return {
    ok,
    checkedAt: startedAt,
    provider: config.provider,
    model: response.model,
    usage: response.usage,
    response: {
      ok: response.json?.ok === true,
      capability: response.json?.capability === 'json_object' ? 'json_object' : '',
    },
  };
}

function parseJsonOrNull(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function clean(value) {
  return String(value || '').trim();
}

function clampInteger(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, Math.round(number)));
}
