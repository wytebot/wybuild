// Who may start a native build, and the runtime kill switch.
import crypto from 'node:crypto';

// Stored flag that can only turn native builds OFF. A changed Vercel environment variable reaches new
// deployments only, so this is what stops builds immediately, without a redeploy.
export const NATIVE_KILL_KEY = 'wb:flag:native-builds-off';
export const NATIVE_PAUSED_MESSAGE = 'Native app builds are paused for maintenance. Please try again later.';

export function isAllowedLogin(list, login) {
  const wanted = String(login || '').toLowerCase();
  return !!wanted && String(list || '').split(',').some((x) => x.trim().toLowerCase() === wanted);
}

// An empty allowlist allows nobody. An unreadable kill flag counts as "off".
export async function nativeGate({ enabled, allowlist, kv, login }) {
  if (!isAllowedLogin(allowlist, login)) return { ok: false, reason: 'not_allowed' };
  if (!enabled) return { ok: false, reason: 'paused' };
  try {
    const killed = await kv.get(NATIVE_KILL_KEY);
    if (killed && String(killed) !== '0') return { ok: false, reason: 'paused' };
  } catch {
    return { ok: false, reason: 'paused' };
  }
  return { ok: true };
}

export const specHash = (raw) => crypto.createHash('sha256')
  .update(typeof raw === 'string' ? raw : JSON.stringify(raw ?? null)).digest('hex');

// Fixed fields only: never pass the spec or an error message (they can quote spec content).
export function logNativeBuild({ login, hash, result }) {
  console.log('[WyBuild native build]', JSON.stringify({ login, specHash: hash, result }));
}
