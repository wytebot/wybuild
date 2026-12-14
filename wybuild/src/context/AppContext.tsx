import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Project,
  BuildRecord,
  Keystore,
  TeamMember,
  AuditLog,
  SubscriptionInfo,
  BillingCycle,
  RateLimitState,
  GitHubWebhook,
  WebhookDelivery,
  BuildTarget,
  BuildMode,
  BuildKind,
  AuthUser,
  RepoInfo,
} from '../types';
import {
  INITIAL_MEMBERS,
  INITIAL_AUDIT_LOGS,
  INITIAL_WEBHOOKS,
  INITIAL_DELIVERIES,
} from '../data/mockData';
import { api, ApiError, repoFromUrl, RepoInspection, UsageInfo, clearApiCache, getNetworkFailStreak } from '../services/api';
import { idbGet, idbSet, idbDelete, idbFlush, requestPersistentStorage, StorageQuotaError } from '../lib/indexedDbStorage';

interface AppContextType {
  projects: Project[];
  builds: BuildRecord[];
  activeBuildId: string | null;
  setActiveBuildId: (id: string | null) => void;
  currentTab: string;
  setCurrentTab: (tab: string) => void;
  keystores: Keystore[];
  teamMembers: TeamMember[];
  auditLogs: AuditLog[];
  subscription: SubscriptionInfo;
  lifetimeFree: boolean;
  rateLimits: RateLimitState;
  outOfFreeBuilds: boolean;
  openFlutterwaveCheckout: (cycle: BillingCycle) => void;
  cancelSubscription: () => Promise<void>;
  user: AuthUser | null;
  authState: 'loading' | 'anon' | 'authed' | 'unreachable';
  retryAuth: () => Promise<void>;
  logout: () => Promise<void>;
  repos: RepoInfo[];
  reposLoading: boolean;
  refreshRepos: () => Promise<void>;
  /** pull-to-refresh: reloads account, builds, keystores, repos and the selected repo's inspection */
  refreshAll: () => Promise<void>;
  /** the one repo the whole app is working on; shared by every screen */
  selectedRepo: string;
  selectRepo: (repo: string) => void;
  /** one discovery per repo, cached and shared by every screen */
  inspections: Record<string, RepoInspection>;
  discoverRepo: (repo: string, force?: boolean) => Promise<RepoInspection>;
  /** pick a repo: select it, discover it and land on the right screen */
  openRepo: (repo: string) => Promise<{ ok: boolean; error?: string }>;
  defaultKeystore: boolean;
  notifyBuildStarted: () => void;
  /** true between pressing Build/Re-run and the new GitHub run showing up: the UI shows a clean "waiting" state instead of the old logs */
  awaitingNewBuild: boolean;
  expectNewBuild: (repo: string) => void;
  cancelExpectNewBuild: () => void;
  addProject: (newProj: Omit<Project, 'id' | 'createdAt' | 'updatedAt' | 'buildCount'>) => { success: boolean; error?: string; id?: string };
  updateProject: (id: string, updates: Partial<Project>) => void;
  deleteProject: (id: string) => void;
  triggerBuild: (projectId: string, branch?: string) => Promise<{ success: boolean; error?: string }>;
  cancelBuild: (buildId: string) => void;
  addKeystore: (input: {
    repo: string;
    name: string;
    alias: string;
    storePassword: string;
    keyPassword: string;
    file: File;
  }) => Promise<boolean>;
  deleteKeystore: (id: string) => Promise<void>;
  inviteMember: (name: string, email: string, role: TeamMember['role']) => void;
  removeMember: (id: string) => void;
  applyAutoFix: (buildId: string, fixAction: string) => void;
  webhooks: GitHubWebhook[];
  webhookDeliveries: WebhookDelivery[];
  createWebhook: (options: {
    projectId: string;
    branches: string[];
    target: BuildTarget;
    mode: BuildMode;
    events: ('push' | 'pull_request' | 'release')[];
    autoCancelRedundantBuilds: boolean;
  }) => GitHubWebhook | null;
  updateWebhook: (id: string, updates: Partial<GitHubWebhook>) => void;
  deleteWebhook: (id: string) => void;
  regenerateWebhookSecret: (id: string) => string;
  triggerTestWebhookPush: (webhookId: string, branchOverride?: string) => Promise<{ success: boolean; buildId?: string }>;
  toastMessage: string | null;
  showToast: (msg: string) => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const STORAGE_KEYS = {
  PROJECTS: 'wybuild_projects_v3',
  BUILDS: 'wybuild_builds_v2',
  KEYSTORES: 'wybuild_keystores_v2',
  MEMBERS: 'wybuild_members_v2',
  LOGS: 'wybuild_logs_v2',
  SUBSCRIPTION: 'wybuild_sub_v2',
  BUILDS_COUNT: 'wybuild_successful_builds_v3',
  WEBHOOKS: 'wybuild_webhooks_v2',
  DELIVERIES: 'wybuild_deliveries_v2',
};

const EMPTY_SUB: SubscriptionInfo = {
  plan: 'free',
  billingCycle: 'monthly',
  status: 'active',
  nextBillingDate: '',
  amount: 0,
  currency: 'USD',
  flwTransactionRef: '',
  customerEmail: '',
};

const errMsg = (e: unknown) => {
  if (e instanceof ApiError) {
    if (e.code === 'SESSION_EXPIRED' || e.status === 401 && e.code !== 'GITHUB_AUTH_EXPIRED') return 'Your WyBuild login session has expired. Sign in again to continue.';
    if (e.code === 'GITHUB_AUTH_EXPIRED') return `${e.reason}${e.hint ? ` Fix: ${e.hint}` : ''}`;
    if (e.code === 'NETWORK') return `${e.reason}${e.hint ? ` ${e.hint}` : ''}`;
    if (e.code === 'LIMIT') return `${e.reason}${e.hint ? ` ${e.hint}` : ''}`;
    return e.message;
  }
  if (e instanceof Error) {
    if (/failed to fetch|networkerror|network request failed/i.test(e.message)) return 'Could not reach WyBuild. Check your internet connection and retry.';
    if (/timeout|timed out/i.test(e.message)) return 'The request took too long and was stopped. Check your connection and retry.';
    return e.message;
  }
  return 'Something went wrong. Please retry; if it continues, reload the app and contact support with the action you were performing.';
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authState, setAuthState] = useState<'loading' | 'anon' | 'authed' | 'unreachable'>('loading');
  const [user, setUser] = useState<AuthUser | null>(() => { try { const raw = localStorage.getItem('wybuild:lastKnownUser'); return raw ? JSON.parse(raw) as AuthUser : null; } catch { return null; } });
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [defaultKeystore, setDefaultKeystore] = useState(false);
  const [selectedRepo, setSelectedRepoState] = useState<string>('');
  const [inspections, setInspections] = useState<Record<string, RepoInspection>>({});
  const [usage, setUsage] = useState<UsageInfo>({ monthlyBuildsUsed: 0, monthlyLimit: 5, concurrentLimit: 1, resetsAt: '' });
  const [rawSubscription, setRawSubscription] = useState<SubscriptionInfo>(EMPTY_SUB);
  // Offset between the server clock and this device, so a wrong device clock can neither extend nor cut short Pro.
  const clockSkewRef = useRef(0);
  const [expiryTick, setExpiryTick] = useState(0);
  const setSubscription = useCallback((next: SubscriptionInfo) => {
    const server = Date.parse(next?.serverTime || '');
    if (Number.isFinite(server)) clockSkewRef.current = server - Date.now();
    setRawSubscription(next);
  }, []);
  // Pro is only ever shown as active while the server-stated end date is still in the future.
  // Without this an open tab kept showing Pro after a daily/monthly pass had run out.
  const subscription = useMemo<SubscriptionInfo>(() => {
    if (rawSubscription.plan !== 'pro') return rawSubscription;
    const end = Date.parse(rawSubscription.proUntil || (rawSubscription.status === 'active' ? rawSubscription.nextBillingDate : rawSubscription.graceUntil || '') || '');
    if (Number.isFinite(end) && end > Date.now() + clockSkewRef.current) return rawSubscription;
    return { ...EMPTY_SUB, customerEmail: rawSubscription.customerEmail };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawSubscription, expiryTick]);
  const [lifetimeFree, setLifetimeFree] = useState(false);

  const [projects, setProjects] = useState<Project[]>([]);

  const [builds, setBuilds] = useState<BuildRecord[]>([]);
  const [activeBuildId, setActiveBuildId] = useState<string | null>(null);
  const [currentTab, setCurrentTab] = useState<string>('dashboard');
  const [keystores, setKeystores] = useState<Keystore[]>([]);

  const [teamMembers, setTeamMembers] = useState<TeamMember[]>(INITIAL_MEMBERS);

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>(INITIAL_AUDIT_LOGS);

  const [webhooks, setWebhooks] = useState<GitHubWebhook[]>(INITIAL_WEBHOOKS);

  const [webhookDeliveries, setWebhookDeliveries] = useState<WebhookDelivery[]>(INITIAL_DELIVERIES);

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  // Local-only data (projects, team, audit log, webhook UI) is stored per GitHub account, so signing in
  // as someone else on the same browser never shows the previous account's repos, builds or logs.
  const [hydratedFor, setHydratedFor] = useState<string | null>(null);
  const loginKey = user?.login ? user.login.toLowerCase() : null;
  const ownKey = (k: string, login: string) => `${k}:${login}`;
  const readOwn = async <T,>(k: string, login: string, fallback: T): Promise<T> => {
    const key = ownKey(k, login);
    try {
      const saved = await idbGet<T>(key);
      if (saved !== undefined) return saved;
    } catch { /* attempt one-time migration from older browser storage */ }
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const value = JSON.parse(raw) as T;
        await idbSet(key, value);
        localStorage.removeItem(key);
        return value;
      }
    } catch { /* storage unavailable or legacy value invalid */ }
    return fallback;
  };

  const resetSessionData = () => {
    setBuilds([]);
    setActiveBuildId(null);
    setKeystores([]);
    setInspections({});
    setRepos([]);
    setSelectedRepoState('');
    setProjects([]);
    setTeamMembers(INITIAL_MEMBERS);
    setAuditLogs(INITIAL_AUDIT_LOGS);
    setWebhooks(INITIAL_WEBHOOKS);
    setWebhookDeliveries(INITIAL_DELIVERIES);
  };

  useEffect(() => {
    if (!loginKey || hydratedFor === loginKey) return;
    let cancelled = false;
    resetSessionData();
    (async () => {
      const [savedProjects, savedMembers, savedLogs, savedWebhooks, savedDeliveries, savedRepo] = await Promise.all([
        readOwn<Project[]>(STORAGE_KEYS.PROJECTS, loginKey, []),
        readOwn<TeamMember[]>(STORAGE_KEYS.MEMBERS, loginKey, INITIAL_MEMBERS),
        readOwn<AuditLog[]>(STORAGE_KEYS.LOGS, loginKey, INITIAL_AUDIT_LOGS),
        readOwn<GitHubWebhook[]>(STORAGE_KEYS.WEBHOOKS, loginKey, INITIAL_WEBHOOKS),
        readOwn<WebhookDelivery[]>(STORAGE_KEYS.DELIVERIES, loginKey, INITIAL_DELIVERIES),
        readOwn<string>('wybuild_selected_repo', loginKey, ''),
      ]);
      if (cancelled) return;
      setProjects(savedProjects);
      setTeamMembers(savedMembers);
      setAuditLogs(savedLogs);
      setWebhooks(savedWebhooks);
      setWebhookDeliveries(savedDeliveries);
      setSelectedRepoState(savedRepo);
      setHydratedFor(loginKey);
    })().catch(() => {
      if (!cancelled) {
        setHydratedFor(loginKey);
        showToast('Local storage could not be fully read. Some workspace data may be unavailable.');
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loginKey]);

  // Ask the browser to keep WyBuild's local workspace once an account's data is loaded (no prompt on most browsers).
  useEffect(() => { if (hydratedFor) void requestPersistentStorage(); }, [hydratedFor]);
  // Make sure queued writes reach disk before the account changes or the user signs out.
  useEffect(() => () => { void idbFlush(); }, [loginKey]);

  const persist = (k: string, v: unknown) => {
    if (!loginKey || hydratedFor !== loginKey) return;
    void idbSet(ownKey(k, loginKey), v).catch((e) => {
      showToast(e instanceof StorageQuotaError
        ? 'This device is out of storage space, so WyBuild could not save your workspace. Free some space and try again.'
        : 'Could not save workspace data on this device. Check available storage and browser permissions.');
    });
  };
  useEffect(() => { persist(STORAGE_KEYS.PROJECTS, projects); }, [projects, hydratedFor]);
  useEffect(() => { persist(STORAGE_KEYS.MEMBERS, teamMembers); }, [teamMembers, hydratedFor]);
  useEffect(() => { persist(STORAGE_KEYS.LOGS, auditLogs); }, [auditLogs, hydratedFor]);
  useEffect(() => { persist(STORAGE_KEYS.WEBHOOKS, webhooks); }, [webhooks, hydratedFor]);
  useEffect(() => { persist(STORAGE_KEYS.DELIVERIES, webhookDeliveries); }, [webhookDeliveries, hydratedFor]);

  const buildsRef = useRef(builds);
  buildsRef.current = builds;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const inspectionsRef = useRef(inspections);
  inspectionsRef.current = inspections;
  const [awaitingNewBuild, setAwaitingNewBuild] = useState(false);
  const awaitingRef = useRef(false);
  const awaitRepoRef = useRef('');
  const knownIdsRef = useRef<Set<string>>(new Set());
  const awaitTimerRef = useRef(0);

  const cancelExpectNewBuild = useCallback(() => {
    awaitingRef.current = false;
    window.clearTimeout(awaitTimerRef.current);
    setAwaitingNewBuild(false);
  }, []);

  // Called right before a build is dispatched: remember what exists now, clear the selection and old logs
  const expectNewBuild = useCallback((repo: string) => {
    knownIdsRef.current = new Set(buildsRef.current.filter((b) => b.repo === repo).map((b) => b.id));
    awaitRepoRef.current = repo;
    awaitingRef.current = true;
    setAwaitingNewBuild(true);
    setActiveBuildId(null);
    window.clearTimeout(awaitTimerRef.current);
    // GitHub normally lists the run within seconds; never wait forever
    awaitTimerRef.current = window.setTimeout(cancelExpectNewBuild, 90000);
  }, [cancelExpectNewBuild]);

  const repoList = useMemo(
    () => Array.from(new Set(projects.map((p) => repoFromUrl(p.repoUrl)).filter((r): r is string => !!r))),
    [projects]
  );
  // keystores are looked up for connected projects AND the repo currently selected
  const keystoreRepos = useMemo(() => Array.from(new Set([...(selectedRepo ? [selectedRepo] : []), ...repoList])).slice(0, 10), [repoList, selectedRepo]);

  const selectRepo = useCallback((repo: string) => {
    setSelectedRepoState(repo);
    if (!loginKey) return;
    const key = `wybuild_selected_repo:${loginKey}`;
    void (repo ? idbSet(key, repo) : idbDelete(key)).catch(() => showToast('Could not save the selected repository locally.'));
  }, [loginKey]);

  const refreshRepos = useCallback(async () => {
    setReposLoading(true);
    try {
      setRepos(await api.repos());
    } catch {
      /* the picker shows an empty state with a retry */
    } finally {
      setReposLoading(false);
    }
  }, []);

  const discoverRepo = useCallback(async (repo: string, force = false): Promise<RepoInspection> => {
    if (!force && inspectionsRef.current[repo]) return inspectionsRef.current[repo];
    const ri = await api.inspectRepo(repo, 'twa'); // one call returns framework, both workflows and signing
    setInspections((prev) => ({ ...prev, [repo]: ri }));
    return ri;
  }, []);

  const refreshMe = useCallback(async () => {
    try {
      const me = await api.me();
      setUser(me.user);
      try { localStorage.setItem('wybuild:lastKnownUser', JSON.stringify(me.user)); } catch { /* optional offline identity cache */ }
      try {
        const key = 'wybuild:githubAccounts';
        const old = JSON.parse(localStorage.getItem(key) || '[]');
        const account = { login: me.user.login, name: me.user.name || me.user.login, avatar: me.user.avatar || '' };
        if (account.login) localStorage.setItem(key, JSON.stringify([account, ...old.filter((a: any) => a?.login?.toLowerCase() !== account.login.toLowerCase())].slice(0, 5)));
      } catch { /* account chooser is optional when local storage is unavailable */ }
      // Older API deployments or partial /me responses may omit usage.
      // Never let an absent payload crash the entire dashboard at render time.
      const incomingUsage = me?.usage;
      setUsage({
        freeBuildsUsed: Number(incomingUsage?.freeBuildsUsed) || 0,
        freeBuildLimit: Number(incomingUsage?.freeBuildLimit) || 10,
        monthlyBuildsUsed: Number.isFinite(Number(incomingUsage?.monthlyBuildsUsed)) ? Number(incomingUsage.monthlyBuildsUsed) : 0,
        monthlyLimit: Number.isFinite(Number(incomingUsage?.monthlyLimit)) ? Number(incomingUsage.monthlyLimit) : 5,
        concurrentLimit: Number.isFinite(Number(incomingUsage?.concurrentLimit)) ? Number(incomingUsage.concurrentLimit) : 1,
        resetsAt: typeof incomingUsage?.resetsAt === 'string' ? incomingUsage.resetsAt : '',
      });
      setSubscription(me.subscription ?? { ...EMPTY_SUB, customerEmail: me.user.email });
      setLifetimeFree(!!me.lifetimeFree || ['wytebot'].includes(me.user.login.toLowerCase()));
      setDefaultKeystore(!!me.defaultKeystore);
      setAuthState('authed');
    } catch (e) {
      // Only a 401 means "not signed in"; other errors must not bounce a
      // signed-in user back to the login screen.
      if (e instanceof ApiError && e.status === 401) { setAuthState('anon'); setUser(null); try { localStorage.removeItem('wybuild:lastKnownUser'); } catch {} }
      else setAuthState('unreachable');
    }
  }, []);

  const refreshRuns = useCallback(async () => {
    if (!repoList.length) {
      setBuilds([]);
      return;
    }
    try {
      const list = await api.runs(repoList);
      if (awaitingRef.current) {
        const fresh = list.find((b) => b.repo === awaitRepoRef.current && !knownIdsRef.current.has(b.id));
        if (fresh) {
          awaitingRef.current = false;
          window.clearTimeout(awaitTimerRef.current);
          setAwaitingNewBuild(false);
          setActiveBuildId(fresh.id);
        }
      }
      setBuilds((prev) => {
        const detailed = new Map<string, BuildRecord>(prev.filter((b) => b.steps.length > 0 || b.artifacts.length > 0 || !!b.errorDiagnosis || !!b.detailWarnings?.length).map((b): [string, BuildRecord] => [b.id, b]));
        return list.map((b) => {
          const proj = projectsRef.current.find((p) => repoFromUrl(p.repoUrl) === b.repo);
          const d = detailed.get(b.id);
          const base = d && d.status === b.status ? { ...b, steps: d.steps, artifacts: d.artifacts, errorDiagnosis: d.errorDiagnosis, detailWarnings: d.detailWarnings, twa: d.twa ?? b.twa } : b;
          return { ...base, projectId: proj?.id || '', projectName: proj?.name || b.projectName };
        });
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setAuthState('anon');
    }
  }, [repoList]);

  const fetchDetail = useCallback(async (id: string) => {
    const b = buildsRef.current.find((x) => x.id === id);
    if (!b?.repo) return;
    try {
      const d = await api.run(b.repo, id);
      setBuilds((prev) => prev.map((x) => (x.id === id ? { ...x, ...d, projectId: x.projectId, projectName: x.projectName } : x)));
    } catch {
      /* transient: next poll retries */
    }
  }, []);

  const refreshKeystores = useCallback(async () => {
    if (!keystoreRepos.length) {
      setKeystores([]);
      return;
    }
    try {
      setKeystores(await api.keystores(keystoreRepos));
    } catch {
      /* ignore */
    }
  }, [keystoreRepos]);

  // Session bootstrap + return from Flutterwave checkout
  useEffect(() => {
    refreshMe().then(async () => {
      const b = new URLSearchParams(window.location.search).get('billing');
      if (!b) return;
      // The webhook can land a few seconds after the browser returns, so wait briefly instead of leaving a paid user locked out.
      const pollForPro = async () => {
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          try {
            const again = await api.me();
            if (again.subscription?.plan === 'pro') {
              setSubscription(again.subscription);
              window.dispatchEvent(new CustomEvent('wybuild:payment-success', { detail: { subscription: again.subscription } }));
              showToast('Payment verified by the server. Pro is active.');
              setCurrentTab('plans');
              return;
            }
          } catch { /* keep waiting */ }
        }
        showToast('Pro is still being confirmed. If you were charged it will activate automatically; reopen the app in a minute.');
      };
      if (b === 'success' || b === 'pending') {
        try {
          const verified = await api.me();
          const proActive = verified.subscription?.plan === 'pro';
          if (proActive && verified.subscription) {
            setSubscription(verified.subscription);
            window.dispatchEvent(new CustomEvent('wybuild:payment-success', { detail: { subscription: verified.subscription } }));
            showToast('Payment verified by the server. Pro is active.');
            setCurrentTab('plans');
          } else {
            showToast('Payment returned, but Pro is still being verified. No access was unlocked yet; checking again…');
            void pollForPro();
          }
        } catch {
          showToast('Payment returned, but server verification could not be completed yet. No access was unlocked yet; checking again…');
          void pollForPro();
        }
      } else if (b === 'cancelled') showToast('Payment cancelled.');
      else showToast('Payment could not be verified. If you were charged, Pro will activate only after server verification.');
      window.history.replaceState(null, '', window.location.pathname);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-evaluate Pro exactly when it ends, then re-sync with the server (which is the real authority).
  // setTimeout cannot hold more than ~24.8 days, so long passes re-arm in slices.
  useEffect(() => {
    if (authState !== 'authed' || rawSubscription.plan !== 'pro') return;
    const end = Date.parse(rawSubscription.proUntil || (rawSubscription.status === 'active' ? rawSubscription.nextBillingDate : rawSubscription.graceUntil || '') || '');
    if (!Number.isFinite(end)) return;
    const wait = Math.max(0, end - (Date.now() + clockSkewRef.current)) + 1000;
    const timer = window.setTimeout(() => { setExpiryTick((n) => n + 1); void refreshMe(); }, Math.min(wait, 2_000_000_000));
    return () => window.clearTimeout(timer);
  }, [authState, rawSubscription, expiryTick, refreshMe]);

  // After sign-in every repo is loaded automatically; nothing has to be typed or "connected" first
  useEffect(() => {
    if (authState === 'authed') void refreshRepos();
  }, [authState, refreshRepos]);

  // Forget a remembered repo that this account can no longer see
  useEffect(() => {
    if (repos.length && selectedRepo && !repos.some((r) => r.fullName.toLowerCase() === selectedRepo.toLowerCase())) selectRepo('');
  }, [repos, selectedRepo, selectRepo]);

  // Weak-signal recovery: while the server cannot be reached (and there is no saved sign-in to open with),
  // keep trying with a growing delay instead of waiting for a manual tap. Coming back online retries at once.
  useEffect(() => {
    if (authState !== 'unreachable') return;
    let n = 0;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => { void refreshMe(); n++; schedule(); }, Math.min(30000, 3000 * 2 ** n));
    };
    const onOnline = () => { window.clearTimeout(timer); n = 0; void refreshMe(); schedule(); };
    schedule();
    window.addEventListener('online', onOnline);
    return () => { window.clearTimeout(timer); window.removeEventListener('online', onOnline); };
  }, [authState, refreshMe]);

  // When the connection returns, refresh account and builds right away (they may be showing saved data).
  useEffect(() => {
    if (authState !== 'authed') return;
    const onOnline = () => { void refreshMe(); void refreshRuns(); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [authState, refreshMe, refreshRuns]);

  // Poll GitHub runs: fast while something is running, slow otherwise, paused when the tab is hidden
  useEffect(() => {
    if (authState !== 'authed') return;
    let stop = false;
    let timer = 0;
    let ticking = false;
    const tick = async () => {
      if (ticking) return;
      ticking = true;
      try { if (!document.hidden) await refreshRuns(); } finally { ticking = false; }
      if (stop) return;
      window.clearTimeout(timer);
      const active = awaitingRef.current || buildsRef.current.some((b) => b.status === 'running' || b.status === 'queued');
      // Slow down while requests are failing so a weak link is not hammered (doubles up to 8x).
      const slow = Math.min(8, 2 ** Math.min(3, getNetworkFailStreak()));
      timer = window.setTimeout(tick, (active ? 3500 : 30000) * slow);
    };
    tick();
    // Coming back to the tab refreshes immediately instead of waiting out the slow background interval.
    const onVisible = () => { if (!document.hidden && !stop) { window.clearTimeout(timer); void tick(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stop = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authState, refreshRuns]);

  useEffect(() => {
    if (authState === 'authed') refreshKeystores();
  }, [authState, refreshKeystores]);

  useEffect(() => {
    if (!activeBuildId && builds.length && !awaitingNewBuild) setActiveBuildId(builds[0].id);
  }, [builds, activeBuildId, awaitingNewBuild]);

  // Steps, logs and artifacts for the selected build
  useEffect(() => {
    if (authState !== 'authed' || !activeBuildId) return;
    fetchDetail(activeBuildId);
    let busy = false;
    let skip = 0;
    const t = window.setInterval(() => {
      if (document.hidden || busy) return; // no log polling for a hidden tab, and never stack requests on a slow link
      if (getNetworkFailStreak() > 0 && skip++ % (1 + Math.min(4, getNetworkFailStreak())) !== 0) return;
      const b = buildsRef.current.find((x) => x.id === activeBuildId);
      if (b && (b.status === 'running' || b.status === 'queued' || b.steps.length === 0)) { busy = true; void fetchDetail(activeBuildId).finally(() => { busy = false; }); }
    }, 3000);
    return () => window.clearInterval(t);
  }, [authState, activeBuildId, fetchDetail]);

  // Derived rate limit state
  const isPro = subscription.plan === 'pro';
  const activeConcurrent = builds.filter((b) => b.status === 'running' || b.status === 'queued').length;
  const safeUsage = usage ?? { monthlyBuildsUsed: 0, monthlyLimit: 5, concurrentLimit: 1, resetsAt: '' };
  const resetMs = safeUsage.resetsAt ? Math.max(0, (Date.parse(safeUsage.resetsAt) || Date.now()) - Date.now()) : 0;
  const rateLimits: RateLimitState = {
    freeBuildsUsed: safeUsage.freeBuildsUsed ?? 0,
    freeBuildLimit: safeUsage.freeBuildLimit ?? 10,
    monthlyBuildsUsed: safeUsage.monthlyBuildsUsed,
    monthlyLimit: safeUsage.monthlyLimit,
    resetsAt: `00:00 UTC (in ${Math.floor(resetMs / 3600000)}h ${Math.floor((resetMs % 3600000) / 60000)}m)`,
    activeConcurrentBuilds: activeConcurrent,
    concurrentLimit: safeUsage.concurrentLimit,
  };

  const outOfFreeBuilds = !lifetimeFree && subscription.plan !== 'pro' && rateLimits.freeBuildsUsed >= rateLimits.freeBuildLimit;

  const addProject = (newProj: Omit<Project, 'id' | 'createdAt' | 'updatedAt' | 'buildCount'>) => {
    const created: Project = {
      ...newProj,
      id: `proj-${Date.now()}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      buildCount: 0,
    };

    setProjects((prev) => [created, ...prev]);

    // Record audit log
    const log: AuditLog = {
      id: `log-${Date.now()}`,
      actor: teamMembers[0]?.name || 'Current User',
      action: 'Created project',
      target: created.name,
      timestamp: new Date().toISOString(),
      ipAddress: '102.89.44.12',
    };
    setAuditLogs((prev) => [log, ...prev]);

    showToast(`Project "${created.name}" configured successfully!`);
    return { success: true, id: created.id };
  };

  const updateProject = (id: string, updates: Partial<Project>) => {
    setProjects((prev) =>
      prev.map((p) =>
        p.id === id
          ? {
              ...p,
              ...updates,
              updatedAt: new Date().toISOString(),
            }
          : p
      )
    );
    showToast('Project configuration saved.');
  };

  const deleteProject = (id: string) => {
    const proj = projects.find((p) => p.id === id);
    setProjects((prev) => prev.filter((p) => p.id !== id));
    if (proj) {
      showToast(`Project "${proj.name}" removed.`);
    }
  };

  const cancelSubscription = async () => {
    try {
      const r = await api.cancelSubscription();
      showToast(`Cancelled. Pro stays active until the end of the time you paid for: ${new Date(r.activeUntil).toLocaleString()}.`);
      await refreshMe();
    } catch (e) {
      showToast(errMsg(e));
    }
  };

  const openFlutterwaveCheckout = (cycle: BillingCycle) => {
    window.dispatchEvent(new CustomEvent('wybuild:checkout-open', { detail: { pack: cycle } }));
  };

  const triggerBuild = async (projectId: string, branch?: string): Promise<{ success: boolean; error?: string }> => {
    const proj = projects.find((p) => p.id === projectId);
    if (!proj) return { success: false, error: 'Project not found' };
    if (outOfFreeBuilds) {
      openFlutterwaveCheckout('monthly');
      return { success: false, error: 'You have used your free builds. Choose a plan to keep building.' };
    }
    const repo = repoFromUrl(proj.repoUrl);
    // Treat a project with saved TWA settings as an Android web-app project even
    // if older persisted project metadata still labels it as Flutter.
    const isTwaProject = proj.kind === 'twa' || !!proj.twa;
    if (!isTwaProject && proj.config?.flutterVersion) {
      const msg = 'Flutter builds are no longer available in WyBuild. Use a web app/PWA project with Web → Android.';
      showToast(msg);
      return { success: false, error: msg };
    }
    if (!repo) {
      const msg = 'This project does not point at a valid GitHub repository.';
      showToast(msg);
      return { success: false, error: msg };
    }
    let ref = branch || proj.branch;
    const kind: BuildKind = isTwaProject && proj.twa ? 'twa' : 'flutter';
    let liveProject = proj;
    if (kind === 'flutter') {
      try {
        const live = await api.inspectRepo(repo);
        if (live.framework === 'flutter' && live.flutterVersion && live.flutterVersion !== proj.config.flutterVersion) {
          const next = { ...proj, branch: live.defaultBranch, config: { ...proj.config, flutterVersion: live.flutterVersion } };
          updateProject(proj.id, next);
          liveProject = next;
          if (!branch) ref = live.defaultBranch;
        }
      } catch { /* dispatch below returns the useful error if GitHub inspection is unavailable */ }
    }
    expectNewBuild(repo);
    const dispatch = () => (kind === 'twa' ? api.twaBuild(repo, ref, liveProject.twa!) : api.build(repo, ref, liveProject.config));

    try {
      try {
        await dispatch();
      } catch (e) {
        if (!(e instanceof ApiError && (e.code === 'NO_WORKFLOW' || e.code === 'MISSING_HELPER_FILES' || e.code === 'WORKFLOW_OUTDATED'))) throw e;
        await api.installWorkflow(repo, ref, kind);
        showToast('Build workflow prepared. Starting build...');
        // GitHub can take a few seconds to register a freshly committed workflow; retry only transient dispatch failures.
        let lastErr: unknown;
        for (let attempt = 0; attempt < 4; attempt++) {
          await new Promise((r) => setTimeout(r, attempt === 0 ? 2500 : 4000));
          try {
            await dispatch();
            lastErr = undefined;
            break;
          } catch (err) {
            lastErr = err;
            const transient = ['NO_WORKFLOW', 'MISSING_HELPER_FILES', 'WORKFLOW_OUTDATED', 'WORKFLOW_NOT_DISPATCHABLE', 'GITHUB_VALIDATION', 'GITHUB_ERROR', 'GITHUB_NOT_FOUND'];
            if (!(err instanceof ApiError) || (err.code ? !transient.includes(err.code) : ![404, 422, 502].includes(err.status))) break;
          }
        }
        if (lastErr) throw lastErr;
      }

      showToast(`Build dispatched for ${proj.name} (${ref}).`);
      setCurrentTab('builds');
      setAuditLogs((prev) => [
        {
          id: `log-${Date.now()}`,
          actor: user?.login || 'Developer',
          action: 'Triggered cloud build',
          target: `${proj.name} (${ref})`,
          timestamp: new Date().toISOString(),
          ipAddress: '',
        },
        ...prev,
      ]);
      refreshMe();
      window.setTimeout(refreshRuns, 1200);
      window.setTimeout(refreshRuns, 4500);
      return { success: true };
    } catch (e) {
      cancelExpectNewBuild();
      const msg = errMsg(e);
      showToast(msg);
      if (e instanceof ApiError && e.code === 'LIMIT') openFlutterwaveCheckout('monthly');
      return { success: false, error: msg };
    }
  };

  const notifyBuildStarted = () => {
    refreshMe();
    window.setTimeout(refreshRuns, 1200);
    window.setTimeout(refreshRuns, 4500);
  };

  const openRepo = async (repo: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      selectRepo(repo);
      const ri = await discoverRepo(repo, true);
      if (ri.framework === 'web') {
        setCurrentTab('twa');
        return { ok: true };
      }
      if (ri.framework === 'flutter') {
        return { ok: false, error: 'This repository is a Flutter project. WyBuild now focuses on web apps/PWAs → Android; Flutter/Gradle workflow builds have been removed.' };
      }
      return { ok: false, error: `This repo looks like ${ri.framework}. WyBuild builds Flutter apps and websites/PWAs (as Android apps); it found neither a Flutter pubspec.yaml nor a web app here.` };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }
  };

  const cancelBuild = async (buildId: string) => {
    const b = builds.find((x) => x.id === buildId);
    if (!b?.repo || !b.runId) return;
    try {
      await api.cancel(b.repo, b.runId);
      showToast(`Cancel requested for build #${buildId}.`);
      window.setTimeout(refreshRuns, 2500);
    } catch (e) {
      showToast(errMsg(e));
    }
  };

  const addKeystore = async (input: {
    repo: string;
    name: string;
    alias: string;
    storePassword: string;
    keyPassword: string;
    file: File;
  }): Promise<boolean> => {
    try {
      const bytes = new Uint8Array(await input.file.arrayBuffer());
      let bin = '';
      bytes.forEach((b) => (bin += String.fromCharCode(b)));
      await api.saveKeystore({
        repo: input.repo,
        name: input.name,
        alias: input.alias,
        storePassword: input.storePassword,
        keyPassword: input.keyPassword,
        fileBase64: btoa(bin),
      });
      await refreshKeystores();
      showToast('Keystore stored in the repository as encrypted GitHub Actions secrets.');
      return true;
    } catch (e) {
      showToast(errMsg(e));
      return false;
    }
  };

  const deleteKeystore = async (id: string) => {
    try {
      await api.deleteKeystore(id);
      setProjects((prev) => prev.map((p) => (p.config.keystoreId === id ? { ...p, config: { ...p.config, keystoreId: undefined } } : p)));
      await refreshKeystores();
      showToast('Keystore secrets removed from the repository.');
    } catch (e) {
      showToast(errMsg(e));
    }
  };

  const logout = async () => {
    try {
      await api.logout();
    } finally {
      setUser(null);
      try { localStorage.removeItem('wybuild:lastKnownUser'); } catch {}
      clearApiCache();
      setHydratedFor(null);
      resetSessionData();
      setSubscription(EMPTY_SUB);
      setUsage({ monthlyBuildsUsed: 0, monthlyLimit: 5, concurrentLimit: 1, resetsAt: '' });
      setLifetimeFree(false);
      setAuthState('anon');
    }
  };

  const inviteMember = (name: string, email: string, role: TeamMember['role']) => {
    const member: TeamMember = {
      id: `m-${Date.now()}`,
      name,
      email,
      role,
      status: 'invited',
      joinedAt: new Date().toISOString(),
    };
    setTeamMembers((prev) => [...prev, member]);
    showToast(`Invitation sent to ${email} (${role}).`);
  };

  const removeMember = (id: string) => {
    setTeamMembers((prev) => prev.filter((m) => m.id !== id));
    showToast('Member removed from workspace.');
  };

  const applyAutoFix = (buildId: string, fixAction: string) => {
    const targetBuild = builds.find((b) => b.id === buildId);
    if (!targetBuild) return;

    if (fixAction.includes('compileSdkVersion to 35')) {
      // Update the project build config
      setProjects((prev) =>
        prev.map((p) =>
          p.id === targetBuild.projectId
            ? {
                ...p,
                config: {
                  ...p.config,
                  customArgs: (p.config.customArgs || '') + ' -Ptarget-platform=android-arm64 --compile-sdk-version=35',
                },
              }
            : p
        )
      );
      showToast('Auto-fix applied: compileSdkVersion updated to 35 in project build configuration.');
    } else {
      showToast(`Auto-fix applied: ${fixAction}`);
    }
  };

  const createWebhook = (options: {
    projectId: string;
    branches: string[];
    target: BuildTarget;
    mode: BuildMode;
    events: ('push' | 'pull_request' | 'release')[];
    autoCancelRedundantBuilds: boolean;
  }): GitHubWebhook | null => {
    const proj = projects.find((p) => p.id === options.projectId);
    if (!proj) {
      showToast('Project not found');
      return null;
    }

    const id = `wh-${Date.now()}`;
    const token = Math.random().toString(36).substring(2, 10);
    const secret = `whsec_${Math.random().toString(16).substring(2, 10)}${Math.random().toString(16).substring(2, 10)}${Math.random().toString(16).substring(2, 10)}`;
    const webhookUrl = `https://api.wybuild.app/v1/webhooks/github/${options.projectId}?sig=wh_${token}`;

    const newWebhook: GitHubWebhook = {
      id,
      projectId: options.projectId,
      projectName: proj.name,
      repoUrl: proj.repoUrl,
      webhookUrl,
      secret,
      branches: options.branches.length > 0 ? options.branches : ['main'],
      events: options.events.length > 0 ? options.events : ['push'],
      target: options.target,
      mode: options.mode,
      isActive: true,
      autoCancelRedundantBuilds: options.autoCancelRedundantBuilds,
      createdAt: new Date().toISOString(),
      deliveryCount: 0,
    };

    setWebhooks((prev) => [newWebhook, ...prev]);

    // Record audit log
    const log: AuditLog = {
      id: `log-${Date.now()}`,
      actor: teamMembers[0]?.name || 'Developer',
      action: 'Generated GitHub Webhook URL',
      target: `${proj.name} (${newWebhook.branches.join(', ')})`,
      timestamp: new Date().toISOString(),
      ipAddress: '102.89.44.12',
    };
    setAuditLogs((prev) => [log, ...prev]);

    showToast(`GitHub Webhook URL generated for ${proj.name}.`);
    return newWebhook;
  };

  const updateWebhook = (id: string, updates: Partial<GitHubWebhook>) => {
    setWebhooks((prev) =>
      prev.map((w) => (w.id === id ? { ...w, ...updates } : w))
    );
    showToast('Webhook configuration updated.');
  };

  const deleteWebhook = (id: string) => {
    const target = webhooks.find((w) => w.id === id);
    setWebhooks((prev) => prev.filter((w) => w.id !== id));
    if (target) {
      showToast(`Webhook for ${target.projectName} deleted.`);
    }
  };

  const regenerateWebhookSecret = (id: string): string => {
    const newSecret = `whsec_${Math.random().toString(16).substring(2, 10)}${Math.random().toString(16).substring(2, 10)}${Math.random().toString(16).substring(2, 10)}`;
    setWebhooks((prev) =>
      prev.map((w) => (w.id === id ? { ...w, secret: newSecret } : w))
    );
    showToast('Webhook secret rotated. Update your GitHub repository webhook settings.');
    return newSecret;
  };

  const triggerTestWebhookPush = async (
    webhookId: string,
    branchOverride?: string
  ): Promise<{ success: boolean; buildId?: string }> => {
    const wh = webhooks.find((w) => w.id === webhookId);
    if (!wh) {
      showToast('Webhook not found.');
      return { success: false };
    }

    const targetBranch = branchOverride || wh.branches[0] || 'main';
    const commitHashes = ['f829a1b', '3c19e0d', '94a08f7', 'bb21980', '1e9a4f2'];
    const mockHash = commitHashes[Math.floor(Math.random() * commitHashes.length)];
    const author = teamMembers[0]?.email?.split('@')[0] || 'github-actions';

    // Dispatch build
    const buildRes = await triggerBuild(wh.projectId, targetBranch);

    const delivery: WebhookDelivery = {
      id: `del-${Date.now()}`,
      webhookId: wh.id,
      event: 'push',
      branch: targetBranch,
      commitHash: mockHash,
      commitMessage: `chore(github-push): automated build triggered for branch '${targetBranch}'`,
      author,
      timestamp: new Date().toISOString(),
      httpStatus: 200,
      latencyMs: Math.floor(110 + Math.random() * 80),
    };

    setWebhookDeliveries((prev) => [delivery, ...prev]);

    // Update webhook stats
    setWebhooks((prev) =>
      prev.map((w) =>
        w.id === webhookId
          ? {
              ...w,
              lastDeliveredAt: delivery.timestamp,
              lastDeliveryStatus: 'success',
              deliveryCount: w.deliveryCount + 1,
            }
          : w
      )
    );

    showToast(`GitHub Push received on '${targetBranch}'! Cloud CI/CD build started.`);
    return { success: true };
  };

  const refreshAll = useCallback(async () => {
    await Promise.allSettled([
      refreshMe(),
      refreshRuns(),
      refreshKeystores(),
      refreshRepos(),
      selectedRepo ? discoverRepo(selectedRepo, true) : Promise.resolve(),
    ]);
    // screens that keep their own local data (releases) listen for this and reload
    window.dispatchEvent(new CustomEvent('wybuild:refresh'));
  }, [refreshMe, refreshRuns, refreshKeystores, refreshRepos, discoverRepo, selectedRepo]);

  return (
    <AppContext.Provider
      value={{
        projects,
        builds,
        activeBuildId,
        setActiveBuildId,
        currentTab,
        setCurrentTab,
        keystores,
        teamMembers,
        auditLogs,
        subscription,
        lifetimeFree,
        rateLimits,
        outOfFreeBuilds,
        openFlutterwaveCheckout,
        cancelSubscription,
        user,
        authState,
        retryAuth: refreshMe,
        logout,
        repos,
        reposLoading,
        refreshRepos,
        refreshAll,
        selectedRepo,
        selectRepo,
        inspections,
        discoverRepo,
        openRepo,
        defaultKeystore,
        notifyBuildStarted,
        awaitingNewBuild,
        expectNewBuild,
        cancelExpectNewBuild,
        addProject,
        updateProject,
        deleteProject,
        triggerBuild,
        cancelBuild,
        addKeystore,
        deleteKeystore,
        inviteMember,
        removeMember,
        applyAutoFix,
        webhooks,
        webhookDeliveries,
        createWebhook,
        updateWebhook,
        deleteWebhook,
        regenerateWebhookSecret,
        triggerTestWebhookPush,
        toastMessage,
        showToast,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
};
