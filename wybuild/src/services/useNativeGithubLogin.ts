import { useCallback, useEffect, useRef, useState } from 'react';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Preferences } from '@capacitor/preferences';
import { API_BASE, isNative } from './apiBase';
import { api, ApiError } from './api';

/**
 * Native GitHub sign-in (Capacitor):
 *   1. PKCE verifier/challenge are made on the device; only the challenge goes to the server.
 *   2. GitHub opens in a Custom Tab. When it finishes, the server hands the app a one-time code.
 *   3. The app picks that code up three ways, whichever happens first, and only one of them can win:
 *        - the <package-id>://auth return link (fast path),
 *        - polling the server with the PKCE verifier (works when the browser cannot reopen the app),
 *        - a pasted one-time code (last resort).
 * A request that is still waiting survives the app being killed in the background: it resumes on the next launch.
 */
const VERIFIER_KEY = 'wybuild:pkceVerifier';
const STARTED_KEY = 'wybuild:pkceStartedAt';
const POLL_EVERY_MS = 2000;
const MAX_WAIT_MS = 5 * 60 * 1000;
const TERMINAL = new Set(['BAD_HANDOFF', 'HANDOFF_EXPIRED', 'HANDOFF_REPLAY', 'HANDOFF_PKCE_MISMATCH', 'HANDOFF_RATE_LIMIT']);

export type NativeLoginPhase = 'idle' | 'opening' | 'waiting' | 'finishing';

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

/** Custom-scheme return target: the app's package id, read from the installed app. */
async function returnScheme(): Promise<string> {
  try {
    const info = await App.getInfo();
    const id = String(info?.id || '').trim().toLowerCase();
    if (/^[a-z][a-z0-9]*(\.[a-z0-9]+)+$/.test(id) && id.length <= 31) return id;
  } catch { /* fall through */ }
  return 'wybuild';
}

export function useNativeGithubLogin(account: string) {
  const native = isNative();
  const [phase, setPhase] = useState<NativeLoginPhase>('idle');
  const [error, setError] = useState('');
  const busy = useRef(false);            // one redeem attempt at a time: the hand-off code is single-use
  const handledCodes = useRef<Set<string>>(new Set());
  const phaseRef = useRef<NativeLoginPhase>('idle');
  const setPhaseBoth = useCallback((p: NativeLoginPhase) => { phaseRef.current = p; setPhase(p); }, []);

  const clearPending = useCallback(async () => {
    await Preferences.remove({ key: VERIFIER_KEY }).catch(() => {});
    await Preferences.remove({ key: STARTED_KEY }).catch(() => {});
  }, []);

  const fail = useCallback(async (message: string) => { await clearPending(); setError(message); setPhaseBoth('idle'); }, [clearPending, setPhaseBoth]);

  /** Runs one redeem attempt. Returns true once signed in (the page reloads into the signed-in app). */
  const redeem = useCallback(async (task: (verifier: string) => Promise<boolean>, quiet: boolean): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    try {
      const { value: verifier } = await Preferences.get({ key: VERIFIER_KEY });
      if (!verifier) { if (!quiet) await fail('This sign-in request expired. Start sign-in again.'); return false; }
      if (!quiet) setPhaseBoth('finishing');
      const done = await task(verifier);
      if (!done) { if (!quiet) setPhaseBoth('waiting'); return false; }
      setPhaseBoth('finishing');
      await clearPending();
      await Browser.close().catch(() => {});
      window.location.reload();
      return true;
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      const message = err instanceof Error ? err.message : 'Could not complete native sign-in.';
      // Weak network or a server hiccup while polling is not worth interrupting the person for: try again next tick.
      if (quiet && !(code && TERMINAL.has(code))) return false;
      if (code && TERMINAL.has(code)) await fail(message); else { setError(message); setPhaseBoth('waiting'); }
      return false;
    } finally { busy.current = false; }
  }, [clearPending, fail, setPhaseBoth]);

  const exchangeCode = useCallback((code: string, quiet = false) => {
    if (handledCodes.current.has(code)) return Promise.resolve(false);
    handledCodes.current.add(code);
    setError('');
    return redeem(async (verifier) => {
      try { await api.exchangeNativeCode(code, verifier); return true; }
      catch (e) {
        // A network failure must not burn the code client-side: let the person retry the same one.
        const c = e instanceof ApiError ? e.code : undefined;
        if (!(c && TERMINAL.has(c))) handledCodes.current.delete(code);
        throw e;
      }
    }, quiet);
  }, [redeem]);

  const pollOnce = useCallback(async () => {
    if (phaseRef.current !== 'waiting') return false;
    const { value: started } = await Preferences.get({ key: STARTED_KEY });
    if (started && Date.now() - Number(started) > MAX_WAIT_MS) { await fail('Sign-in took too long and was cancelled. Tap Sign in with GitHub to try again.'); return false; }
    return redeem(async (verifier) => { const r = await api.pollNativeLogin(verifier); return !!r.accessToken; }, true);
  }, [fail, redeem]);

  // Deep link (fast path), plus resuming a sign-in that was still open when the app was last closed.
  useEffect(() => {
    if (!native) return;
    let alive = true;
    const consume = (url?: string | null) => {
      if (!url || !alive) return;
      let parsed: URL; try { parsed = new URL(url); } catch { return; }
      if (parsed.protocol !== 'wybuild:' || parsed.hostname !== 'auth') return;
      const code = parsed.searchParams.get('code'); if (code) void exchangeCode(code);
    };
    const onUrl = (event: Event) => consume((event as CustomEvent).detail?.url);
    window.addEventListener('wybuild-native-url-open', onUrl);
    try { const queued = (window as any).__WYBUILD_PENDING_APP_URLS__; if (Array.isArray(queued)) for (const u of queued.splice(0, 10)) consume(u); } catch { /* optional */ }
    void App.getLaunchUrl().then(v => consume(v?.url)).catch(() => {});
    void (async () => {
      const [{ value: verifier }, { value: started }] = await Promise.all([Preferences.get({ key: VERIFIER_KEY }), Preferences.get({ key: STARTED_KEY })]);
      if (!alive || !verifier || !started) return;
      if (Date.now() - Number(started) > MAX_WAIT_MS) { await clearPending(); return; }
      if (phaseRef.current === 'idle') { setPhaseBoth('waiting'); void pollOnce(); }
    })();
    return () => { alive = false; window.removeEventListener('wybuild-native-url-open', onUrl); };
  }, [native, exchangeCode, clearPending, pollOnce, setPhaseBoth]);

  // While waiting: poll on a timer, and immediately when the person comes back to the app or closes the browser.
  useEffect(() => {
    if (!native || phase !== 'waiting') return;
    const timer = setInterval(() => { void pollOnce(); }, POLL_EVERY_MS);
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];
    try { handles.push(App.addListener('appStateChange', s => { if (s.isActive) void pollOnce(); }) as any); } catch { /* optional */ }
    try { handles.push(App.addListener('appUrlOpen', () => { void pollOnce(); }) as any); } catch { /* optional */ }
    try { handles.push(Browser.addListener('browserFinished', () => { void pollOnce(); }) as any); } catch { /* optional on some platforms */ }
    return () => { clearInterval(timer); handles.forEach(h => { void Promise.resolve(h).then(x => x.remove()).catch(() => {}); }); };
  }, [native, phase, pollOnce]);

  const begin = useCallback(async () => {
    if (busy.current) return;
    setError(''); setPhaseBoth('opening');
    try {
      const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
      const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
      await Preferences.set({ key: VERIFIER_KEY, value: verifier });
      await Preferences.set({ key: STARTED_KEY, value: String(Date.now()) });
      const scheme = await returnScheme();
      const url = `${API_BASE}/api/auth/login?native=1&challenge=${encodeURIComponent(challenge)}&return=${encodeURIComponent(scheme)}${account ? `&login=${encodeURIComponent(account)}` : ''}`;
      setPhaseBoth('waiting');
      await Browser.open({ url, presentationStyle: 'popover' });
    } catch (err) { await fail(err instanceof Error ? err.message : 'Could not open GitHub sign-in.'); }
  }, [account, fail, setPhaseBoth]);

  const cancel = useCallback(async () => { await clearPending(); await Browser.close().catch(() => {}); setError(''); setPhaseBoth('idle'); }, [clearPending, setPhaseBoth]);

  const submitManualCode = useCallback(async (raw: string) => {
    const code = raw.trim(); if (!code) return;
    if (handledCodes.current.has(code)) { setError('That one-time code was already used. Start GitHub sign-in again for a fresh one.'); return; }
    await exchangeCode(code);
  }, [exchangeCode]);

  return { phase, error, begin, cancel, submitManualCode, active: phase !== 'idle' };
}
