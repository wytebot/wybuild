import crypto from 'node:crypto';

/**
 * GitHub authorization codes are single-use. Browsers, webviews and link
 * handlers can replay a callback URL (or deliver it twice) while the first
 * serverless invocation is still exchanging the code. Claim the code before
 * contacting GitHub so only one invocation can consume it.
 *
 * Only a SHA-256 digest is used in the storage key; the raw OAuth code is
 * never persisted. Claims expire automatically so abandoned callbacks do
 * not leave permanent locks.
 */
export function oauthCallbackClaimKey(code) {
  const digest = crypto.createHash('sha256').update(String(code || '')).digest('hex');
  return `wb:oauth-callback-claim:${digest}`;
}

export async function claimOAuthCallback({ kv, code, now = Date.now() }) {
  const value = { claimedAt: now };
  const result = await kv.set(oauthCallbackClaimKey(code), value, { nx: true, ex: 600 });
  return result === 'OK' || result === true;
}
