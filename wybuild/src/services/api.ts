import { apiUrl, authHeaders, isNative, saveNativeToken, clearNativeToken } from './apiBase';
import { AuthUser, BillingCycle, BuildConfiguration, BuildKind, BuildRecord, Keystore, RepoInfo, SubscriptionInfo, TwaConfig } from '../types';

export class ApiError extends Error {
  status: number;
  code?: string;
  hint?: string;
  details?: Record<string, unknown>;
  /** the bare cause, without the hint appended */
  reason: string;
  constructor(message: string, status: number, code?: string, hint?: string, details?: Record<string, unknown>) {
    super(hint ? `${message} Fix: ${hint}` : message);
    this.reason = message;
    this.status = status;
    this.code = code;
    this.hint = hint;
    this.details = details;
  }
}

// Identical GETs that are already in flight share one network call (several components ask for the same data at once).
const inflightGets = new Map<string, Promise<unknown>>();
function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  if (method !== 'GET' || init.body || init.signal) return requestNow<T>(path, init);
  const existing = inflightGets.get(path);
  if (existing) return existing as Promise<T>;
  const p = requestNow<T>(path, init).finally(() => { if (inflightGets.get(path) === p) inflightGets.delete(path); });
  inflightGets.set(path, p);
  return p;
}

// ---- Weak-connection resilience -------------------------------------------------------------------------------
// Reads (GET) are retried with backoff and fall back to the last good copy; writes are never retried automatically,
// because a request that timed out on a slow link may still have been accepted by the server.
const RETRY_STATUS = new Set([408, 429, 502, 503, 504]);
const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 90_000;
const GET_ATTEMPTS = 3;
const CACHE_PREFIX = 'wybuild:gc:';
const CACHE_MAX_CHARS = 400_000;
const CACHE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
// Only read-only views that are safe to show slightly stale. Billing/inspection/build-trigger calls are never cached.
const CACHEABLE = /^(me|repos|runs|run|keystore|billing\/config)(\?|$)/;

let failStreak = 0;
let degraded = false;
/** Consecutive failed network calls; lets pollers slow down instead of hammering a weak link. */
export const getNetworkFailStreak = () => failStreak;

function announceNetwork(online: boolean, message?: string) {
  try { window.dispatchEvent(new CustomEvent('wybuild:network', { detail: { online, message } })); } catch { /* non-browser */ }
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const backoffMs = (attempt: number, retryAfter?: string | null) => {
  const secs = Number(retryAfter);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, 8000);
  return Math.min(6000, 700 * 2 ** attempt) + Math.floor(Math.random() * 400);
};

export function clearApiCache() {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
  } catch { /* storage unavailable */ }
}
function readCache<T>(path: string): T | null {
  if (!CACHEABLE.test(path)) return null;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + path);
    if (!raw) return null;
    const { at, data } = JSON.parse(raw) as { at: number; data: T };
    return Date.now() - at <= CACHE_MAX_AGE_MS ? data : null;
  } catch { return null; }
}
function writeCache(path: string, data: unknown) {
  if (!CACHEABLE.test(path)) return;
  try {
    if (path === 'me') {
      // A different account signing in on this device must never be shown the previous account's saved data.
      const login = String((data as any)?.user?.login || '').toLowerCase();
      if (login && localStorage.getItem(CACHE_PREFIX + 'owner') !== login) { clearApiCache(); localStorage.setItem(CACHE_PREFIX + 'owner', login); }
    }
    const raw = JSON.stringify({ at: Date.now(), data });
    if (raw.length > CACHE_MAX_CHARS) return;
    localStorage.setItem(CACHE_PREFIX + path, raw);
  } catch { /* quota or private mode: the cache is only a convenience */ }
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const outer = init.signal;
  const onAbort = () => ctrl.abort();
  if (outer) { if (outer.aborted) ctrl.abort(); else outer.addEventListener('abort', onAbort, { once: true }); }
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...init, signal: ctrl.signal }); }
  finally { clearTimeout(timer); outer?.removeEventListener('abort', onAbort); }
}

async function requestNow<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const isRead = method === 'GET';
  const where = `${method} /api/${path.split('?')[0]}`;
  const timeoutMs = isRead ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS;
  let res: Response | null = null;
  let timedOut = false;
  try {
    const mergedHeaders = await authHeaders({ ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers as Record<string, string> || {}) });
    const attempts = isRead ? GET_ATTEMPTS : 1;
    for (let i = 0; i < attempts; i++) {
      const started = Date.now();
      try {
        res = await fetchWithTimeout(apiUrl(path), { credentials: isNative() ? 'omit' : 'same-origin', ...init, headers: mergedHeaders }, timeoutMs);
        if (RETRY_STATUS.has(res.status) && i < attempts - 1) { const wait = backoffMs(i, res.headers.get('Retry-After')); res = null; await sleep(wait); continue; }
        break;
      } catch (e) {
        res = null;
        if (init.signal?.aborted) throw e; // the caller cancelled on purpose: no retry
        timedOut = Date.now() - started >= timeoutMs - 50;
        if (i < attempts - 1) { await sleep(backoffMs(i)); continue; }
        throw e;
      }
    }
  } catch {
    failStreak++;
    const saved = isRead ? readCache<T>(path) : null;
    if (saved) { degraded = true; announceNetwork(false, 'Weak connection: showing saved data'); return saved; }
    throw new ApiError(
      timedOut ? `The WyBuild server took too long to answer (${where}).` : `Could not reach the WyBuild server (${where}).`,
      0, 'NETWORK',
      !navigator.onLine ? 'You appear to be offline.'
        : isRead ? 'Your connection looks weak or the server may be redeploying. Retry in a few seconds.'
        : 'Your connection looks weak. If this action may have gone through, check its status before sending it again.',
    );
  }
  if (!res) throw new ApiError(`Could not reach the WyBuild server (${where}).`, 0, 'NETWORK');
  if (isRead && res.status >= 500) {
    // Still failing after retries: prefer the last good copy over an error screen.
    const saved = readCache<T>(path);
    if (saved) { failStreak++; degraded = true; announceNetwork(false, 'Weak connection: showing saved data'); return saved; }
  }
  failStreak = 0;
  if (degraded && res.status < 500) { degraded = false; announceNetwork(true); }
  const raw = await res.text();
  let data: any = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = null; }
  if (res.status === 401) clearApiCache();
  if (!res.ok) {
    if (data === null) {
      // the response was not our JSON error: a platform page (Vercel 404/500/timeout) rather than the app
      const platform = res.status === 404 ? 'The API route does not exist on this deployment (the serverless function was not deployed or vercel.json rewrites are missing).'
        : (res.status === 504 || res.status === 408) && path.split('?')[0] === 'twa-build'
          ? 'WyBuild took too long to confirm the build request. Open Builds and refresh before retrying: GitHub may already have accepted the run. If no run appears after a minute, retry.'
        : res.status === 504 || res.status === 408 ? 'The server function timed out. Retry shortly; if this action may have completed, check its status before submitting it again.'
        : res.status >= 500 ? 'The server function crashed before it could respond; check the Vercel function logs.' : '';
      throw new ApiError(`${where} returned HTTP ${res.status} ${res.statusText} with a non-JSON body.`, res.status, 'NON_JSON_RESPONSE', platform || undefined);
    }
    throw new ApiError(data.error || `${where} failed with HTTP ${res.status} ${res.statusText}.`, res.status, data.code, data.hint, data.details);
  }
  if (isRead && data) writeCache(path, data);
  return (data ?? {}) as T;
}

const post = <T,>(path: string, body: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });
const enc = encodeURIComponent;

export type RepoEnvKind = 'variable' | 'secret';
export interface RepoEnv {
  variables: { name: string; value: string; updatedAt: string }[];
  /** GitHub never returns secret values. `managed` = owned by the Keystore page */
  secrets: { name: string; updatedAt: string; managed: boolean }[];
}

export interface TwaInspection {
  detected: Partial<Pick<TwaConfig, 'webUrl' | 'webManifestUrl' | 'name' | 'launcherName' | 'themeColor' | 'backgroundColor' | 'startUrl' | 'display' | 'orientation' | 'iconUrl' | 'maskableIconUrl' | 'monochromeIconUrl' | 'packageId' | 'additionalTrustedOrigins' | 'shortcuts'>>;
  compatReport?: { version: number; summary: { status: 'red' | 'amber' | 'green'; blocking: number; warnings: number; filesScanned: number }; findings: Array<{ id: string; level: 'blocking' | 'warning'; file: string; line: number; message: string }>; note?: string };
  /** native features the live site's code appears to use (suggestions) */
  featureHints?: ('notifications' | 'location' | 'camera' | 'microphone' | 'vibration')[];
  checks: { id: string; ok: boolean; level: 'ok' | 'warn' | 'error'; msg: string }[];
  assetlinks: { present: boolean; packages: string[] };
  pwa: {
    ready: boolean;
    manifest: { url: string; id: string; scope: string; startUrl: string; display: string; orientation: string; name: string; shortName: string };
    serviceWorker: { present: boolean; url: string; source: string; reachable: boolean };
    icons: { primary: string; primarySize: number | null; maskable: string; monochrome: string };
    checks: { id: string; ok: boolean; level: 'ok' | 'warn' | 'error'; msg: string }[];
  };
}


export interface RepoInspection {
  repo: string;
  name: string;
  defaultBranch: string;
  framework: 'flutter' | 'expo' | 'react-native' | 'web' | 'unknown';
  flutterVersion: string;
  packageId?: string;
  workflowInstalled: boolean;
  workflowUpToDate: boolean;
  compatReport?: { version: number; summary: { status: 'red' | 'amber' | 'green'; blocking: number; warnings: number; filesScanned: number }; findings: Array<{ id: string; level: 'blocking' | 'warning'; file: string; line: number; message: string }>; note?: string };
  workflows?: { flutter: { installed: boolean; upToDate: boolean }; twa: { installed: boolean; upToDate: boolean } };
  /** repo = repo has its own key, default = server default key will be copied in automatically, none = needs an upload */
  signing?: 'repo' | 'default' | 'none';
  /** why the Vercel default key cannot be used (only set when signing is 'none') */
  signingProblem?: string;
  homepage?: string;
  /** values read from a web manifest / package.json inside the repo; used only to fill blanks the live site does not publish */
  web?: { source: string; name: string; launcherName: string; themeColor: string; backgroundColor: string; display: string; orientation: string; startUrl: string; manifestUrl?: string; id?: string; scope?: string; iconCount?: number; hasMaskableIcon?: boolean; hasMonochromeIcon?: boolean; serviceWorker?: string };
  pwa?: { manifestFound: boolean; manifestPath: string; serviceWorkerFound: boolean; serviceWorkerPath: string; maskableIcon: boolean; monochromeIcon: boolean };
  canPush?: boolean;
  private?: boolean;
  latestCommitSha?: string;
  nativeBuild?: { hasPackageJson: boolean; hasBuildScript: boolean; buildScript: string; capacitorDeclared: boolean; capacitorMajor: number; firebaseConfigFound: boolean; sourceBuildCandidate: boolean; sourceBuildReason?: string };
}

export interface UsageInfo {
  freeBuildsUsed?: number;
  freeBuildLimit?: number;
  monthlyBuildsUsed: number;
  monthlyLimit: number;
  concurrentLimit: number;
  resetsAt: string;
}

export interface ReleasePrep {
  files: { name: string; size: number; kind: 'apk' | 'aab'; sha256: string }[];
  packageId: string;
  versionName: string;
  versionCode: string;
  tag: string;
  name: string;
  notes: string;
  notesSource: 'github' | 'fallback';
  previousTag?: string;
  target: { sha: string; branch: string };
  tagExists: boolean;
  releaseExists: boolean;
  existingReleaseUrl?: string;
  canPush: boolean;
  /** Existing repository tags returned by the release-preparation endpoint. */
  tagSuggestions?: string[];
}

export interface ReleaseResult { ok: true; url: string; draft: boolean; tag: string; assets: { name: string; url: string; size: number }[] }

export interface NativeScreen {
  id: string;
  title: string;
  kind: 'text' | 'counter' | 'list';
  body?: string;
  label?: string;
  items?: string[];
}

export interface NativeAppSpec {
  appName: string;
  packageId: string;
  versionName: string;
  versionCode: number;
  minSdk?: number;
  themeSeed?: string;
  screens: NativeScreen[];
}

export const api = {
  me: () => request<{ user: AuthUser; subscription: SubscriptionInfo | null; usage: UsageInfo; lifetimeFree?: boolean; nativeBuilds?: boolean; nativeMaintenance?: boolean; pricing?: Record<BillingCycle, number>; pricingNgn?: Record<BillingCycle, number>; defaultKeystore?: boolean; defaultKeystoreProblem?: string }>('me'),
  automationDiagnose: (body: { repo: string; runId: string | number }) => post<{ diagnosis: { title: string; category: string; summary: string; rootCause: string; suggestions: string[]; canAutoFix: boolean; filesToInspect?: string[]; manualSteps?: string[] }; engine: string; usage?: { inputTokens: number; outputTokens: number } }>('automation/diagnose', body),
  automationFix: (body: { repo: string; runId: string | number; branch: string }) => post<{ applied: boolean; summary: string; fixes: { path: string; reason: string; commit: string }[]; settingsChanges: { key: string; value: string; where: string }[]; manualSteps: string[]; engine: string }>('automation/fix', body),
  automationIntegrateApi: (body: { repo: string; branch: string; integrationId: string; goal?: string; shell?: 'twa' | 'standalone' }) => post<{ applied: boolean; upToDate?: boolean; integration: string; summary: string; fixes: { path: string; reason: string; commit: string }[]; manualSteps: string[]; requiresSecrets: boolean; detectedCapabilities?: string[]; verificationChecks?: string[]; status?: string; actualCostUsd?: number; engine: string; usage?: { inputTokens: number; outputTokens: number }; buildVerified?: boolean; verificationMessage?: string }>('automation/integrate-api', body),
  exchangeNativeCode: async (code: string, verifier: string) => {
    const r = await request<{ ok: true; accessToken: string; user: AuthUser }>('auth/native/exchange', { method: 'POST', body: JSON.stringify({ code, verifier }), headers: { 'Content-Type': 'application/json' } });
    await saveNativeToken(r.accessToken); return r;
  },
  /** Fallback to the custom-scheme return: asks the server whether the browser finished GitHub sign-in for this PKCE verifier. */
  pollNativeLogin: async (verifier: string) => {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 15_000);
    try {
      const r = await request<{ ok: true; pending?: boolean; accessToken?: string; user?: AuthUser }>('auth/native/poll', { method: 'POST', body: JSON.stringify({ verifier }), headers: { 'Content-Type': 'application/json' }, signal: ctl.signal });
      if (r.accessToken) await saveNativeToken(r.accessToken);
      return r;
    } finally { clearTimeout(timer); }
  },
  logout: async () => { try { await post<{ ok: true }>('auth/logout', {}); } finally { if (isNative()) await clearNativeToken(); } return { ok: true as const }; },
  loginWithToken: async (token: string) => {
    if (isNative()) {
      const result = await request<{ ok: true; login: string; tokenType: 'classic' | 'fine-grained'; accessToken: string }>('auth/token', { method: 'POST', body: JSON.stringify({ token }), headers: { 'Content-Type': 'application/json', 'X-WyBuild-Native': '1' } });
      if (result.accessToken) await saveNativeToken(result.accessToken);
      return result;
    }
    return post<{ ok: true; login: string; tokenType: 'classic' | 'fine-grained' }>('auth/token', { token });
  },
  repos: () => request<{ repos: RepoInfo[] }>('repos').then((r) => r.repos),
  inspectRepo: (repo: string, kind: BuildKind = 'twa') => request<RepoInspection>(`inspect-repo?repo=${enc(repo)}&kind=${kind}`),
  workflow: (repo: string, branch: string, kind: BuildKind = 'twa') =>
    request<{ installed: boolean; upToDate: boolean }>(`workflow?repo=${enc(repo)}&branch=${enc(branch)}&kind=${kind}`),
  resetSigning: (repo: string) => post<{ ok: true; signing: 'default' }>('signing/reset', { repo }),
  installWorkflow: (repo: string, branch: string, kind: BuildKind = 'twa') => post<{ ok: true }>('install-workflow', { repo, branch, kind }),
  twaBuild: (repo: string, branch: string, twa: TwaConfig) => {
    const { output, storeReady, useKeystore, ...rest } = twa;
    const clean = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== '' && v !== undefined && !(Array.isArray(v) && !v.length)));
    return post<{ ok: true }>('twa-build', { repo, branch, output, storeReady, useKeystore, twa: clean });
  },
  releasePrepare: (repo: string, artifactId: number) => request<ReleasePrep>(`release/prepare?repo=${enc(repo)}&artifactId=${artifactId}`),
  releasePublish: (body: { repo: string; artifactId: number; tag: string; name: string; body: string; files: string[]; prerelease: boolean; draft: boolean }) =>
    post<ReleaseResult>('release/publish', body),
  twaInspect: (url: string) => post<TwaInspection>('twa/inspect', { url }),
  nativeBuild: (repo: string, branch: string, spec: NativeAppSpec) => post<{ ok: true }>('native/build', { repo, branch, spec }),
  twaAssetlinks: (url: string, packageId: string, fingerprint?: string) =>
    post<{ published: boolean; fingerprintMatches: boolean | null; fingerprints: string[] }>('twa/assetlinks', { url, packageId, fingerprint }),
  build: (repo: string, branch: string, config: BuildConfiguration) =>
    post<{ ok: true }>('build', { repo, branch, config: { ...config, useKeystore: !!config.keystoreId } }),
  runs: (repos: string[]) => request<{ builds: BuildRecord[] }>(`runs?repos=${enc(repos.join(','))}`).then((r) => r.builds),
  run: (repo: string, id: string) => request<{ build: BuildRecord }>(`run?repo=${enc(repo)}&id=${enc(id)}`).then((r) => r.build),
  cancel: (repo: string, runId: number) => post<{ ok: true }>('cancel', { repo, runId }),
  keystores: (repos: string[]) => request<{ keystores: Keystore[] }>(`keystore?repos=${enc(repos.join(','))}`).then((r) => r.keystores),
  saveKeystore: (body: { repo: string; name: string; alias: string; storePassword: string; keyPassword: string; fileBase64: string }) =>
    post<{ ok: true }>('keystore', body),
  deleteKeystore: (repo: string) => request<{ ok: true }>(`keystore?repo=${enc(repo)}`, { method: 'DELETE' }),
  repoEnv: (repo: string) => request<RepoEnv>(`env?repo=${enc(repo)}`),
  saveRepoEnv: (kind: RepoEnvKind, body: { repo: string; name: string; value: string; create: boolean }) =>
    post<{ ok: true }>(`env/${kind}`, body),
  deleteRepoEnv: (kind: RepoEnvKind, repo: string, name: string) =>
    request<{ ok: true }>(`env/${kind}?repo=${enc(repo)}&name=${enc(name)}`, { method: 'DELETE' }),
  billingConfig: () => request<{ encryptionKey: string; currency: string; pricing: Record<BillingCycle, number>; pricingNgn?: Record<BillingCycle, number> }>('billing/config'),
  checkout: (body: {
    cycle: BillingCycle;
    card: {
      nonce: string;
      encrypted_card_number: string;
      encrypted_expiry_month: string;
      encrypted_expiry_year: string;
      encrypted_cvv: string;
    };
  }) => post<{
    chargeId: string;
    reference: string;
    status: string;
    nextAction: any;
    redirectUrl?: string | null;
  }>('billing/checkout', body),
  authorizeBilling: (body: {
    chargeId: string;
    type: 'pin' | 'otp';
    pin?: { nonce: string; encrypted_pin: string };
    otp?: string;
  }) => post<{ chargeId: string; status: string; nextAction: any; redirectUrl?: string | null }>('billing/authorize', body),
  cancelSubscription: () => post<{ ok: true; activeUntil: string }>('billing/cancel', {}),
  billingStatus: (chargeId: string) =>
    request<{ id: string; reference: string; status: string; nextAction: any; redirectUrl?: string | null }>(
      `billing/status?chargeId=${enc(chargeId)}`
    ),
};

/** "https://github.com/owner/repo(.git)" or "owner/repo" -> "owner/repo" */
export function repoFromUrl(input: string): string | null {
  const m = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(input.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}
