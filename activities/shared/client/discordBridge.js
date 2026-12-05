// Discord Embedded App SDK bridge with local browser fallback.
// Only imports the vendored SDK when Discord query params (frame_id & instance_id) are present.
import { httpUrl } from './urls.js';
import { getIdentity } from './identity.js';

const ROOM_RE = /^[A-Za-z0-9_-]{1,64}$/;
const READY_TIMEOUT_MS = 5000;

/**
 * Pure helper: inspects a URL query string and determines Discord vs local mode.
 * @param {string} [search]
 * @returns {{ mode: 'discord' | 'local', instanceId: string, platform: string, channelId: string | null, guildId: string | null }}
 */
export function detectMode(search = '') {
  const q = new URLSearchParams(search || '');
  const frameId = q.get('frame_id');
  const rawInstance = q.get('instance_id');
  if (frameId && rawInstance) {
    const safeInstance = ROOM_RE.test(rawInstance) ? rawInstance : 'discord-room';
    return {
      mode: 'discord',
      instanceId: safeInstance,
      platform: q.get('platform') || 'desktop',
      channelId: q.get('channel_id') || null,
      guildId: q.get('guild_id') || null,
    };
  }
  const rawRoom = q.get('room') || 'local-dev';
  const safeRoom = ROOM_RE.test(rawRoom) ? rawRoom : 'local-dev';
  return {
    mode: 'local',
    instanceId: safeRoom,
    platform: 'web',
    channelId: null,
    guildId: null,
  };
}

let bootPromise = null;

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

/**
 * Initializes the Activity context ONCE per document lifecycle.
 * Safe to call multiple times (returns the same promise).
 */
export function initDiscordBridge() {
  if (bootPromise) return bootPromise;
  bootPromise = boot();
  return bootPromise;
}

async function boot() {
  const detected = detectMode(globalThis.location?.search ?? '');
  const identity = getIdentity();

  if (detected.mode !== 'discord') {
    return {
      mode: 'local',
      instanceId: detected.instanceId,
      channelId: null,
      guildId: null,
      platform: 'web',
      sdk: null,
      fallbackReason: null,
      identity,
    };
  }

  try {
    const cfgRes = await withTimeout(
      fetch(httpUrl('../../api/config', import.meta.url)),
      READY_TIMEOUT_MS,
      'CONFIG_TIMEOUT',
    );
    if (!cfgRes.ok) throw new Error(`CONFIG_HTTP_${cfgRes.status}`);
    const cfg = await cfgRes.json();
    if (!cfg.clientId) throw new Error('MISSING_CLIENT_ID');

    const sdkModUrl = httpUrl('../../vendor/discord-sdk/index.mjs', import.meta.url);
    const { DiscordSDK } = await withTimeout(import(sdkModUrl), READY_TIMEOUT_MS, 'SDK_IMPORT_TIMEOUT');
    const sdk = new DiscordSDK(cfg.clientId);
    await withTimeout(sdk.ready(), READY_TIMEOUT_MS, 'SDK_READY_TIMEOUT');

    return {
      mode: 'discord',
      instanceId: ROOM_RE.test(sdk.instanceId) ? sdk.instanceId : detected.instanceId,
      channelId: sdk.channelId ?? detected.channelId,
      guildId: sdk.guildId ?? detected.guildId,
      platform: sdk.platform ?? detected.platform,
      sdk,
      fallbackReason: null,
      identity,
    };
  } catch (err) {
    console.warn('[discordBridge] Falling back to local mode:', err?.message || err);
    return {
      mode: 'local',
      instanceId: detected.instanceId,
      channelId: detected.channelId,
      guildId: detected.guildId,
      platform: detected.platform,
      sdk: null,
      fallbackReason: err?.message || 'SDK_FAILED',
      identity,
    };
  }
}
