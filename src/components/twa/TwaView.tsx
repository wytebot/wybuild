import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { api, ApiError, repoFromUrl, RepoInspection, TwaInspection } from '../../services/api';
import { KeystoreForm } from '../KeystoreForm';
import { Select } from '../ui/Select';
import { NativeBuildPanel } from '../native/NativeBuildPanel';
import { ColorSwatchButton } from '../ui/ColorField';
import { LinkMode, LinkRule, Project, TwaConfig } from '../../types';
import { checkLinkRule, LINK_MODES, LINK_PRESETS } from '../../services/links';
import { AlertTriangle, Check, CheckCircle2, Github, Globe2, KeyRound, Link2, Loader2, Package, Play, RefreshCw, Search, Smartphone, Wrench, XCircle, Sparkles } from 'lucide-react';

const EMPTY: TwaConfig = {
  webUrl: '', apiBaseUrl: '', apiPrefixes: ['/api'], authMode: 'none', returnScheme: '', webFallbackUrl: '', compatibilityAcknowledged: false, packageId: '', name: '', launcherName: '', versionName: '1.0.0', versionCode: undefined,
  themeColor: '#0f172a', backgroundColor: '#ffffff', startUrl: '/', iconUrl: '', maskableIconUrl: '', monochromeIconUrl: '',
  display: 'standalone', orientation: 'default', fallbackType: 'customtabs', shell: 'standalone', enableNotifications: false,
  enableSiteSettingsShortcut: true, locationDelegation: false, playBilling: false, additionalTrustedOrigins: [], linkRules: [],
  androidPermissions: [], shortcuts: [], minSdkVersion: 24, expectedFingerprint: '', predictiveBack: false, nativeFeatures: [], playSigningFingerprint: '', output: 'both', storeReady: true, useKeystore: true, minifyEnabled: true, shrinkResources: true, abiFilters: ['arm64-v8a'], debugVariant: false, emulatorSmokeTest: true, qualityGates: true, allow16kPageSizeOverride: false, androidVariant: '', privacyPolicyUrl: '', allowLoopbackCleartext: false,
};

const FEATURES = [
  { id: 'notifications', label: 'Notifications', hint: 'Allow the app to post Android notifications from supported WyBuild native calls', permission: 'POST_NOTIFICATIONS', playPolicy: 'Request only for user-visible notifications; exact alarms need a separate policy review.' },
  { id: 'location', label: 'Location', hint: 'Use Android location permission for the site', permission: 'ACCESS_FINE_LOCATION', playPolicy: 'Background location requires a separate Play declaration; request only the level needed.' },
  { id: 'camera', label: 'Camera', hint: 'Site can use the camera (declared as optional so Play still lists the app on every phone)', permission: 'CAMERA', playPolicy: 'Keep camera hardware optional; explain capture purpose before the runtime prompt.' },
  { id: 'microphone', label: 'Microphone', hint: 'Allow the site to request the microphone', permission: 'RECORD_AUDIO', playPolicy: 'Use a prominent disclosure before recording; do not record in the background without policy review.' },
  { id: 'contacts', label: 'Contacts access', hint: 'Declare READ_CONTACTS for apps that read the address book. Prefer WyBuild.contacts.pick() when selecting one contact; the Android picker avoids broad address-book access.', permission: 'READ_CONTACTS', playPolicy: 'Prefer the system contact picker; broad address-book access needs strong justification.' },
  { id: 'vibration', label: 'Vibration', hint: 'Allow vibration from supported web APIs', permission: 'VIBRATE', playPolicy: 'Normal install-time permission; use only for clear user feedback.' },
  { id: 'bluetooth', label: 'Bluetooth', hint: 'Connect to nearby Bluetooth devices when the app genuinely needs it (Android 12+ runtime prompts are handled by the native plugin)', permission: 'BLUETOOTH_CONNECT', playPolicy: 'Nearby-device access must support a user-facing device connection feature.' },
  { id: 'nearbywifi', label: 'Nearby Wi-Fi devices', hint: 'Discover/connect to nearby Wi-Fi devices when supported by your implementation', permission: 'NEARBY_WIFI_DEVICES', playPolicy: 'Request only when a nearby Wi-Fi device feature is actually used.' },
  { id: 'audiomodify', label: 'Audio settings', hint: 'Change audio routing/settings only for apps that provide audio tools', permission: 'MODIFY_AUDIO_SETTINGS', playPolicy: 'Use only for explicit audio routing or processing controls.' },
  { id: 'biometricpermission', label: 'Biometric hardware', hint: 'Declare biometric hardware support for a real biometric feature', permission: 'USE_BIOMETRIC', playPolicy: 'Use for local authentication only; explain the protected action.' },
] as const;

// Tools that only ever existed in the retired URL-only WebView shell (twa-native.py / WyBuildActivity). The workflow no longer
// builds that shell, and window.WyBuildNative (Capacitor) has no implementation of these, so they are listed as NOT available
// rather than advertised as "in every build". Implement them as a Capacitor plugin in capacitor-finalize.py before moving any back.
const NATIVE_NOT_IN_CAPACITOR = [
  { id: 'keepawake', label: 'Keep screen awake', hint: 'No native bridge is provided.' },
  { id: 'securescreen', label: 'Secure screen', hint: 'Screenshot blocking (FLAG_SECURE) is not provided.' },
  { id: 'speech', label: 'Voice input & read aloud', hint: 'No native bridge is provided.' },
  { id: 'calendar', label: 'Add to calendar', hint: 'No native add-event bridge is provided.' },
  { id: 'shortcuts', label: 'Launcher shortcuts', hint: 'Dynamic app-icon shortcuts are not generated.' },
  { id: 'rate', label: 'Rate app', hint: 'No store-listing bridge is provided. Android app settings can be opened with WyBuildNative.permissions.openSettings().' },
] as const;

const CAPACITOR_NATIVE = [
  'Camera/photo picker', 'Geolocation', 'Local notifications', 'Firebase sign-in (provider setup required)',
  'Remote push registration (FCM setup required)', 'Biometric authentication', 'Clipboard', 'Device and battery info',
  'Filesystem, save files and downloads (app-private Documents by default)', 'Contact picker (no permission)', 'System photo picker (no permission)', 'App lifecycle and back-button events', 'Haptics', 'Network status/events', 'Share out',
  'Pull to refresh and edge swipe back (opt-in; enabled automatically when ticked)', 'Open browser', 'Status bar', 'Screen orientation', 'Preferences storage', 'Keyboard control', 'Action sheets and alerts',
] as const;

const NATIVE_OPT_IN = [
  { id: 'biometric', label: 'Biometric unlock', hint: 'Fingerprint / face / device PIN gate for private areas (adds USE_BIOMETRIC). Local unlock only.' },
  { id: 'sharetarget', label: 'Incoming Share Target', hint: 'Receive shared text, links and supported files from Android apps (standalone/Capacitor)' },
  { id: 'reminders', label: 'Local reminders', hint: 'Adds POST_NOTIFICATIONS and scheduled reminders; in Capacitor source builds the standard Notification API also works automatically. Scheduling ahead of time uses WyBuildNative.' },
  { id: 'googleauth', label: 'Native Firebase sign-in', hint: 'Capacitor source builds only. Google needs Firebase Android configuration; Apple provider support depends on provider/plugin setup.' },
  { id: 'push', label: 'Remote push notifications', hint: 'Capacitor source builds only. Requires matching google-services.json, Firebase Messaging, and server-side token delivery.' },
  { id: 'pulltorefresh', label: 'Pull to refresh', hint: 'Capacitor source builds only. WyBuild automatically enables a pull-down gesture that reloads the current page; your site can override it with enable({ onRefresh }).' },
  { id: 'swipeback', label: 'Edge swipe to go back', hint: 'Capacitor source builds only. Works automatically: swiping in from the screen edge goes back through your site history. Your site can customise it with enable({ onBack }).' },
  { id: 'shareout', label: 'Native Share Sheet', hint: 'Works automatically: your site’s navigator.share() opens Android’s share sheet (text, links and files). No site code needed.' },
  { id: 'fileaccess', label: 'Native File Access', hint: 'Adds the app-file bridge (WyBuildNative.files). Needs a call from your site code; downloads are covered by Native Downloads.' },
  { id: 'downloads', label: 'Native Downloads', hint: 'Works automatically: download links (<a download>, blob and data links) save the file and open Android’s save/share sheet. No site code needed.' },
  { id: 'networkstatus', label: 'Network Status Events', hint: 'Works automatically: navigator.onLine and the online/offline events follow Android’s validated connection.' },
  { id: 'deviceinfo', label: 'Device Information', hint: 'Works automatically for navigator.getBattery(); model and OS details are available through WyBuildNative.device.' },
  { id: 'haptics', label: 'Haptic Feedback', hint: 'Works automatically: navigator.vibrate() produces Android haptic feedback. Richer effects use WyBuildNative.haptics.' },
  { id: 'playbilling', label: 'Google Play Billing', hint: 'Capacitor source builds only. Adds WyBuildNative.playBilling (products, purchase, restore) using Google Play Billing. Needs the app published on a Play testing track, in-app products configured in Play Console, and server-side purchase verification.' },
  { id: 'deeplinks', label: 'Deep Link Handling', hint: 'Works automatically: links to your site’s address open the matching page inside the app.' },
  { id: 'localnotifications', label: 'Scheduled Local Notifications', hint: 'Works automatically: your site’s standard Notification API posts Android notifications (permission is requested by Notification.requestPermission()).' },
] as const;

const CAPACITOR_ONLY_NATIVE_FEATURES = new Set(['downloads','biometric','sharetarget','reminders','googleauth','push','pulltorefresh','swipeback','shareout','fileaccess','networkstatus','deviceinfo','haptics','deeplinks','localnotifications','playbilling']);
const CAPACITOR_ONLY_INTEGRATIONS = new Set(['contacts','native_downloads','native_camera','native_share','notifications_local','push_notifications','device_info','network_status','haptics','clipboard']);
function nativeFeatureCompatibility(id: string, shell: string, nativeBuild?: RepoInspection['nativeBuild']) {
  if (shell === 'twa') return { ok: false, label: 'INCOMPATIBLE WITH TWA', reason: 'Trusted Web Activity does not expose the WyBuild native bridge. Switch to Standard / standalone.' };
  if (CAPACITOR_ONLY_NATIVE_FEATURES.has(id)) {
    if (!nativeBuild?.hasBuildScript || !nativeBuild.sourceBuildCandidate) return { ok: false, label: 'INCOMPATIBLE — NO SOURCE BUILD', reason: `WyBuild cannot verify a compatible static source build (${nativeBuild?.sourceBuildReason || 'repository inspection pending'}). Add a supported static build script that outputs index.html.` };
    if (['googleauth','push'].includes(id) && !nativeBuild.firebaseConfigFound) return { ok: false, label: 'MISSING FIREBASE CONFIG', reason: 'Add google-services.json for the exact Android package ID before enabling this feature.' };
    return { ok: true, label: 'CAPACITOR SOURCE BUILD', reason: `Compatible with a source-build candidate (${nativeBuild.buildScript}); the workflow still verifies that the script produces index.html.` };
  }
  return { ok: true, label: 'COMPATIBLE', reason: 'Supported by the selected Standard / standalone workflow.' };
}
function integrationCompatibility(id: string, shell: string, nativeBuild?: RepoInspection['nativeBuild']) {
  if (shell === 'twa' && CAPACITOR_ONLY_INTEGRATIONS.has(id)) return { ok: false, label: 'INCOMPATIBLE WITH TWA', reason: 'This integration uses native Capacitor APIs. Select Standard / standalone.' };
  if (id === 'firebase_auth' && !nativeBuild?.hasPackageJson) return { ok: false, label: 'MISSING PACKAGE MANIFEST', reason: 'Firebase Authentication needs a root package.json so WyBuild can declare the firebase dependency.' };
  if (id === 'push_notifications' && !nativeBuild?.firebaseConfigFound) return { ok: false, label: 'MISSING FIREBASE CONFIG', reason: 'Remote push needs google-services.json for the exact Android package ID before WyBuild can prepare the integration.' };
  if (CAPACITOR_ONLY_INTEGRATIONS.has(id)) {
    if (!nativeBuild?.hasBuildScript || !nativeBuild.sourceBuildCandidate) return { ok: false, label: 'INCOMPATIBLE — NO SOURCE BUILD', reason: `WyBuild cannot verify a compatible static source build (${nativeBuild?.sourceBuildReason || 'repository inspection pending'}). Add a supported static build script that outputs index.html.` };
    return { ok: true, label: 'SOURCE BUILD CANDIDATE', reason: `Uses ${nativeBuild.buildScript}; the actual build must still produce a static index.html.` };
  }
  return { ok: true, label: 'COMPATIBLE', reason: 'This integration can be added as a web helper in the selected workflow; provider configuration may still be required.' };
}

const SCREEN_MODES = [
  { id: 'standalone', label: 'Standard', hint: 'Status and navigation bars stay visible' },
  { id: 'fullscreen', label: 'Fullscreen', hint: 'Hides the status and navigation bars; swipe from an edge to peek at them' },
  { id: 'fullscreen-sticky', label: 'Sticky fullscreen', hint: 'Bars stay hidden and re-hide on their own after a peek (games, readers, video)' },
] as const;

const input = 'w-full h-11 bg-[#050707] border border-white/[.08] rounded-lg px-3 text-white focus:border-emerald-400/50 focus:outline-none';
const card = 'rounded-2xl bg-[#070a09] border border-white/[.06] p-4 sm:p-5';

function featureState(cfg: TwaConfig, id: string) {
  if (id === 'notifications') return cfg.enableNotifications;
  if (id === 'location') return cfg.locationDelegation;
  return cfg.androidPermissions.includes(FEATURES.find(f => f.id === id)?.permission || '');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const TwaView: React.FC = () => {
  const { projects, builds, repos, addProject, updateProject, setCurrentTab, subscription, selectedRepo, selectRepo, inspections, discoverRepo, notifyBuildStarted, expectNewBuild, cancelExpectNewBuild, openFlutterwaveCheckout, defaultKeystore, outOfFreeBuilds } = useApp();
  const saved = projects.filter(p => p.kind === 'twa' && p.twa);
  const [cfg, setCfg] = useState<TwaConfig>(EMPTY);
  const repo = selectedRepo;
  const repoInspection: RepoInspection | null = repo ? inspections[repo] ?? null : null;
  const [apiIntegrationId, setApiIntegrationId] = useState('rest_api');
  const [apiIntegrationGoal, setApiIntegrationGoal] = useState('');
  const [apiIntegrationBusy, setApiIntegrationBusy] = useState(false);
  const [apiIntegrationStatus, setApiIntegrationStatus] = useState<'needs-update' | 'current' | 'unknown'>('needs-update');
  const [apiIntegrationError, setApiIntegrationError] = useState('');
  const [apiIntegrationResult, setApiIntegrationResult] = useState<any>(null);
  useEffect(() => { setApiIntegrationStatus('needs-update'); setApiIntegrationResult(null); setApiIntegrationError(''); }, [repo]);
  const [inspection, setInspection] = useState<TwaInspection | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [needKey, setNeedKey] = useState(false);
  const inspectedUrl = useRef('');
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  // replace the whole form and make the new values visible to discover() in the same tick
  const replaceCfg = (next: TwaConfig) => { cfgRef.current = next; setCfg(next); };

  const signing = repoInspection?.signing;
  const signingReady = signing === 'repo' || signing === 'default' || (signing === undefined && defaultKeystore);
  const latestBuild = useMemo(() => [...builds].filter(b => b.kind === 'twa' && b.repo === repo).sort((a,b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0], [builds, repo]);
  const savedProject = editingId ? projects.find(p => p.id === editingId) : undefined;
  // key-order independent, and projects saved before a setting existed (e.g. linkRules) compare equal to its default
  const stable = (v: unknown): string => JSON.stringify(v, (_k, val) => val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b))) : val);
  const withDefaults = (t: TwaConfig) => ({ ...EMPTY, ...t, fallbackType: 'customtabs' });
  const settingsChanged = !!savedProject?.twa && stable(withDefaults(savedProject.twa)) !== stable(withDefaults(cfg));
  const sourceChanged = !!latestBuild?.commitHash && !!repoInspection?.latestCommitSha && !repoInspection.latestCommitSha.startsWith(latestBuild.commitHash);
  const buildCurrent = !!latestBuild && latestBuild.status === 'success' && !settingsChanged && !sourceChanged;
  const workflow = repoInspection?.workflows?.twa ?? { installed: repoInspection?.workflowInstalled ?? false, upToDate: repoInspection?.workflowUpToDate ?? false };

  const set = <K extends keyof TwaConfig>(key: K, value: TwaConfig[K]) => setCfg(c => ({ ...c, [key]: value }));

  // Never bill from the client: this also keeps standalone APK billing identical to browser billing.

  const applyInspection = (r: TwaInspection, url: string) => {
    setInspection(r);
    const fresh = inspectedUrl.current !== url; // a different site replaces old detections; the same site only fills blanks
    inspectedUrl.current = url;
    const detected = Object.fromEntries(Object.entries(r.detected).filter(([, v]) => v !== undefined && v !== ''));
    setCfg(c => {
      const next: Record<string, unknown> = { ...c };
      for (const [k, v] of Object.entries(detected)) {
        const cur = (c as unknown as Record<string, unknown>)[k];
        if (fresh || cur === '' || cur === undefined || (Array.isArray(cur) && !cur.length)) next[k] = v;
      }
      next.fallbackType = 'customtabs';
      return next as unknown as TwaConfig;
    });
  };

  /** fill only the blanks from the manifest/package.json that lives in the repo */
  const fillFromRepo = (ri: RepoInspection) => {
    const w = ri.web;
    if (!w) return;
    setCfg(c => {
      const next: TwaConfig = { ...c };
      const blank = (v: unknown) => v === '' || v === undefined;
      if (blank(c.name) && w.name) next.name = w.name;
      if (blank(c.launcherName) && (w.launcherName || w.name)) next.launcherName = w.launcherName || w.name;
      if (blank(c.themeColor) || (editingId == null && c.themeColor === EMPTY.themeColor && w.themeColor)) next.themeColor = w.themeColor || c.themeColor;
      if (editingId == null && c.backgroundColor === EMPTY.backgroundColor && w.backgroundColor) next.backgroundColor = w.backgroundColor;
      if (editingId == null && c.display === EMPTY.display && (w.display === 'fullscreen' || w.display === 'minimal-ui')) next.display = w.display;
      if (editingId == null && c.orientation === 'default' && (w.orientation === 'portrait' || w.orientation === 'landscape')) next.orientation = w.orientation;
      if (editingId == null && c.startUrl === '/' && w.startUrl) next.startUrl = w.startUrl;
      return next;
    });
  };

  /** THE discover: repository + web app together, one button, one click */
  const discover = async () => {
    const r = repoFromUrl(repo);
    if (!r) return setError('Choose a GitHub repository first.');
    setBusy(true); setError(''); setStage('Discovering…');
    try {
      const ri = await discoverRepo(r, true);
      const url = cfgRef.current.webUrl || ri.homepage || '';
      if (url) {
        if (!cfgRef.current.webUrl) setCfg(c => ({ ...c, webUrl: url }));
        try { applyInspection(await api.twaInspect(url), url); }
        catch (e: any) { setError(`Repository found, but the live site could not be read (${e?.message || 'unreachable'}). Check the address and tap Discover again.`); }
      }
      fillFromRepo(ri);
      if (!url) setError('Repository found, but no live address was found (GitHub website field, package.json homepage, CNAME or Pages). Enter the address of your live web app (for example https://yourapp.com) and tap Discover again.');
    } catch (e: any) { setError(e?.message || 'Could not discover this repository.'); }
    finally { setBusy(false); setStage(''); }
  };

  const loadProject = (p: Project) => {
    if (!p.twa) return;
    const r = repoFromUrl(p.repoUrl) || '';
    inspectedUrl.current = p.twa.webUrl;
    replaceCfg({ ...EMPTY, ...p.twa, fallbackType: 'customtabs' });
    setBuildMode(p.twa.shell === 'twa' ? 'twa' : 'capacitor');
    if (r) selectRepo(r);
    setEditingId(p.id);
    setInspection(null);
    setError(''); setNeedKey(false);
  };

  // Choosing a repo (here or anywhere else) discovers it automatically, and restores its saved app if there is one
  const lastAuto = useRef('');
  useEffect(() => {
    if (!repo || lastAuto.current === repo) return;
    lastAuto.current = repo;
    const existing = projects.find(p => p.kind === 'twa' && p.twa && repoFromUrl(p.repoUrl)?.toLowerCase() === repo.toLowerCase());
    if (existing) loadProject(existing);
    else { setEditingId(null); replaceCfg(EMPTY); setInspection(null); inspectedUrl.current = ''; }
    void discover();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo]);

  const toggleFeature = async (id: string) => {
    const on = !featureState(cfg, id);
    if (on && (cfg.shell || 'standalone') === 'twa' && ['push', 'googleauth', 'pulltorefresh', 'swipeback'].includes(id)) {
      window.alert('This native feature is not available in pure Trusted Web Activity mode. Switch to Capacitor / standalone before enabling it.');
      return;
    }
    if (id === 'notifications') return set('enableNotifications', on);
    if (id === 'location') return set('locationDelegation', on);
    const permission = FEATURES.find(f => f.id === id)?.permission;
    if (!permission) return;
    set('androidPermissions', on ? [...cfg.androidPermissions, permission] : cfg.androidPermissions.filter(p => p !== permission));
  };

  const linkRules: LinkRule[] = cfg.linkRules || [];
  const setRules = (next: LinkRule[]) => set('linkRules', next);
  const addRule = (pattern = '', mode: LinkMode = 'internal') => {
    if (pattern && linkRules.some(r => r.pattern.toLowerCase() === pattern)) return;
    setRules([...linkRules, { pattern, mode }]);
  };
  const changeRule = (i: number, patch: Partial<LinkRule>) => setRules(linkRules.map((r, j) => j === i ? { ...r, ...patch } : r));
  const hasMode = (m: LinkMode) => linkRules.some(r => r.pattern.trim() && r.mode === m);

  /** Explicit action: overwrite this repo's signing secrets with the WyBuild (Vercel) default key. */
  const useDefaultKey = async () => {
    const r = repoFromUrl(repo);
    if (!r) return;
    if (!window.confirm(`Replace the signing key stored in ${r} with the WyBuild default key?\n\nApps already published with the old key can only be updated with that old key.`)) return;
    setBusy(true); setError('');
    try { await api.resetSigning(r); await discoverRepo(r, true); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  /** One button: discover anything missing, install the workflow, make sure signing exists, dispatch. */
  const build = async () => {
    setError(''); setNeedKey(false);
    const r = repoFromUrl(repo);
    if (!r) return setError('Choose the GitHub repository for this Android build.');
    if (!cfg.webUrl) return setError('Enter the address of your live web app first (https://…).');
    if (!cfg.webUrl.startsWith('https://')) return setError('Your web app must use HTTPS.');
    const badLink = (cfg.linkRules || []).map(x => ({ x, e: checkLinkRule(x) })).find(v => v.e);
    if (badLink) return setError(`Link handling: "${badLink.x.pattern || 'empty rule'}" - ${badLink.e}`);
    const selectedIncompatible = (cfg.nativeFeatures || []).map(id => ({ id, compatibility: nativeFeatureCompatibility(id, cfg.shell || 'standalone', repoInspection?.nativeBuild) })).find(item => !item.compatibility.ok);
    if (selectedIncompatible) return setError(`Native feature “${selectedIncompatible.id}” is incompatible with this workflow: ${selectedIncompatible.compatibility.reason}`);
    if (outOfFreeBuilds) { openFlutterwaveCheckout('monthly'); return; }
    setBusy(true);
    try {
      if (cfg.packageId && !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(cfg.packageId)) throw new Error('Package ID must look like com.yourbrand.app (lowercase letters, digits, underscores, at least two parts).');
      let twaCfg = cfg;
      if (!cfg.packageId) {
        setStage('Reading your web app…');
        const wi = await api.twaInspect(cfg.webUrl);
        applyInspection(wi, cfg.webUrl);
        twaCfg = { ...cfg, ...Object.fromEntries(Object.entries(wi.detected).filter(([, v]) => v !== undefined && v !== '' )) } as TwaConfig;
        if (!twaCfg.packageId) throw new Error('A package ID could not be generated from this web address.');
      }
      setStage('Checking repository…');
      const ri = await discoverRepo(r, true);
      if (ri.canPush === false) throw new Error('Your GitHub account cannot push to this repository, so WyBuild cannot install its workflow. Sign in as the owner, get write access, or pick a fork.');
      if (ri.signing === 'none') { setNeedKey(true); setBusy(false); setStage(''); return; }
      const wf = ri.workflows?.twa ?? { installed: ri.workflowInstalled, upToDate: ri.workflowUpToDate };
      const installedNow = !wf.installed || !wf.upToDate;
      if (installedNow) { setStage('Installing the WyBuild workflow…'); await api.installWorkflow(r, ri.defaultBranch, 'twa'); }
      const branch = ri.defaultBranch;
      const project = { name: twaCfg.name || new URL(twaCfg.webUrl).hostname, description: 'Capacitor / Android web app build', repoUrl: `https://github.com/${r}`, branch, kind: 'twa' as const, twa: { ...twaCfg, shortcuts: twaCfg.shortcuts.filter(x => x.name && x.url), fallbackType: 'customtabs' as const, useKeystore: true, storeReady: true }, config: { target: 'apk' as const, mode: 'release' as const, flutterVersion: 'stable', dartDefines: [], obfuscate: false, splitDebugInfo: false, runTests: false, customArgs: '' } };
      let id = editingId;
      if (id) updateProject(id, project);
      else { const res = addProject(project); if (!res.success || !res.id) throw new Error(res.error || 'Could not save the project.'); id = res.id; setEditingId(id); }
      setStage('Starting the build…');
      const transient = ['NO_WORKFLOW', 'MISSING_HELPER_FILES', 'WORKFLOW_OUTDATED', 'WORKFLOW_NOT_DISPATCHABLE', 'GITHUB_NOT_FOUND', 'GITHUB_VALIDATION', 'GITHUB_ERROR'];
      expectNewBuild(r);
      for (let attempt = 0; ; attempt++) {
        try { await api.twaBuild(r, branch, project.twa); break; }
        catch (e) {
          // GitHub needs a few seconds to register a workflow we just committed
          if (!(installedNow && attempt < 4 && e instanceof ApiError && !!e.code && transient.includes(e.code))) throw e;
          await sleep(attempt === 0 ? 2500 : 4000);
        }
      }
      void discoverRepo(r, true);
      notifyBuildStarted();
      setCurrentTab('builds');
    } catch (e: any) {
      cancelExpectNewBuild();
      if (e instanceof ApiError && e.code === 'LIMIT') openFlutterwaveCheckout('monthly');
      setError(e?.message || 'Build could not be started.');
    } finally { setBusy(false); setStage(''); }
  };

  const runApiIntegration = async () => {
    if (!repo) { setApiIntegrationError('Select a GitHub repository first.'); return; }
    const branch = repoInspection?.defaultBranch;
    if (!branch) { setApiIntegrationError('WyBuild could not determine the default branch. Refresh repository inspection and try again.'); return; }
    const compatibility = integrationCompatibility(apiIntegrationId, cfg.shell || 'standalone', repoInspection?.nativeBuild);
    if (!compatibility.ok) { setApiIntegrationError(`${compatibility.label}: ${compatibility.reason}`); return; }
    setApiIntegrationBusy(true); setApiIntegrationStatus('unknown'); setApiIntegrationError(''); setApiIntegrationResult(null);
    try {
      const result = await api.automationIntegrateApi({ repo, branch, integrationId: apiIntegrationId, goal: apiIntegrationGoal.trim(), shell: cfg.shell === 'twa' ? 'twa' : 'standalone' });
      setApiIntegrationResult(result);
      setApiIntegrationStatus(result.applied || result.upToDate || result.status === 'up_to_date' ? 'current' : 'needs-update');
    } catch (e) { setApiIntegrationStatus('needs-update'); setApiIntegrationError(e instanceof Error ? e.message : 'API integration automation failed.'); }
    finally { setApiIntegrationBusy(false); }
  };

  const reset = () => { replaceCfg(EMPTY); setBuildMode('capacitor'); setInspection(null); setEditingId(null); setError(''); setNeedKey(false); inspectedUrl.current = ''; };

  const chip = (ok: boolean, good: string, todo: string) => <span className={`px-2.5 py-1 rounded-full border ${ok ? 'border-emerald-400/20 text-emerald-300' : 'border-amber-400/20 text-amber-300'}`}>{ok ? good : todo}</span>;
  const pushable = repos.filter(r => r.canPush);
  const readOnlyRepo = repoInspection?.canPush === false;
  const missing = !repo ? 'Choose a repository' : !cfg.webUrl ? 'Enter your web app address' : '';

  const [nativeOn, setNativeOn] = useState(false);
  const [nativePaused, setNativePaused] = useState(false);
  const [buildMode, setBuildMode] = useState<'capacitor' | 'twa' | 'native'>('capacitor');
  useEffect(() => {
    api.me().then(r => { setNativeOn(!!r.nativeBuilds); setNativePaused(!!r.nativeMaintenance); }).catch(() => setNativeOn(false));
  }, []);

  const nativeTab = nativeOn || nativePaused;
  const chooseBuildMode = (mode: 'capacitor' | 'twa' | 'native') => {
    setBuildMode(mode);
    if (mode === 'capacitor') set('shell', 'standalone');
    if (mode === 'twa') { set('shell', 'twa'); set('nativeFeatures', []); }
  };
  const modeToggle = (
    <div role="tablist" aria-label="Android build workflow" className={`grid ${nativeTab ? 'grid-cols-3' : 'grid-cols-2'} gap-2`}>
      <button type="button" role="tab" aria-selected={buildMode === 'capacitor'} onClick={() => chooseBuildMode('capacitor')}
        className={`min-h-14 rounded-lg border px-2 py-2 text-left ${buildMode === 'capacitor' ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200' : 'border-white/10 text-slate-400'}`}>
        <span className="block text-sm font-semibold">Capacitor</span><span className="block text-[10px] opacity-70">Web source + native plugins</span>
      </button>
      <button type="button" role="tab" aria-selected={buildMode === 'twa'} onClick={() => chooseBuildMode('twa')}
        className={`min-h-14 rounded-lg border px-2 py-2 text-left ${buildMode === 'twa' ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200' : 'border-white/10 text-slate-400'}`}>
        <span className="block text-sm font-semibold">TWA</span><span className="block text-[10px] opacity-70">Chrome Trusted Web Activity</span>
      </button>
      {nativeTab && <button type="button" role="tab" aria-selected={buildMode === 'native'} onClick={() => chooseBuildMode('native')}
        className={`min-h-14 rounded-lg border px-2 py-2 text-left ${buildMode === 'native' ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200' : 'border-white/10 text-slate-400'}`}>
        <span className="block text-sm font-semibold">Native Android</span><span className="block text-[10px] opacity-70">Existing web repo → signed APK/AAB</span>
      </button>}
    </div>
  );

  if (buildMode === 'native' && nativeTab) {
    return <div className="max-w-4xl mx-auto p-3 sm:p-6 space-y-4 text-xs">
      <header>
        <div className="flex items-center gap-2"><Smartphone className="w-5 h-5 text-emerald-300"/><h1 className="text-xl font-bold text-white">Web project to Android</h1></div>
        <p className="text-slate-500 mt-1">Builds your existing static web app and packages it in an Android application shell. No Kotlin screens or web-code rewrite required.</p>
      </header>
      {modeToggle}
      <section className={card}>
        {repo
          ? <NativeBuildPanel paused={nativePaused} repo={repo} branch={repoInspection?.defaultBranch || 'main'} signing={repoInspection?.signing || (defaultKeystore ? 'default' : undefined)} signingProblem={repoInspection?.signingProblem} onStarted={() => setCurrentTab('builds')} />
          : <p className="text-slate-400">Choose a GitHub repository first.</p>}
      </section>
    </div>;
  }

  return <div className="max-w-4xl mx-auto p-3 sm:p-6 space-y-4 text-xs">
    <header>
      <div className="flex items-center gap-2"><Smartphone className="w-5 h-5 text-emerald-300"/><h1 className="text-xl font-bold text-white">Web → Android</h1></div>
      <p className="text-slate-500 mt-1">Pick the repo, tap Discover once, press Build. Buildable web source uses Capacitor + Android Gradle; a site with no buildable source needs the Trusted Web Activity shell. WyBuild installs the workflow and signs the app for you.</p>
    </header>
    {modeToggle}

    {saved.length > 0 && <div className="flex gap-2 overflow-x-auto pb-1">{saved.map(p => <button key={p.id} onClick={() => loadProject(p)} className={`px-3 py-2 rounded-lg border whitespace-nowrap ${editingId === p.id ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200' : 'border-white/[.07] text-slate-400'}`}>{p.name}</button>)}<button onClick={reset} className="px-3 py-2 text-slate-500">+ New</button></div>}

    <section className={card}>
      <div className="flex items-center gap-2 text-white font-semibold"><Github className="w-4 h-4 text-emerald-300"/>Repository &amp; web app</div>
      <div className="grid sm:grid-cols-2 gap-3 mt-3">
        <div>
          <label className="text-slate-500">GitHub repository</label>
          <Select
            title="GitHub repository"
            className={input}
            value={repo}
            onChange={selectRepo}
            placeholder={repos.length ? 'Choose a repository…' : 'Loading repositories…'}
            options={[
              ...(repo && !repos.some(r => r.fullName === repo) ? [{ value: repo, label: repo }] : []),
              ...pushable.map(r => ({ value: r.fullName, label: r.fullName })),
              ...repos.filter(r => !r.canPush).map(r => ({ value: r.fullName, label: `${r.fullName} (read-only)`, hint: 'You can’t push to this repository' })),
            ]}
          />
        </div>
        <div>
          <label className="text-slate-500">Live web app address</label>
          <input className={input} placeholder="https://yourapp.com" value={cfg.webUrl} onChange={e => set('webUrl', e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void discover(); }}/>
        </div>
      </div>
      <button onClick={discover} disabled={busy || !repo} className="mt-3 w-full sm:w-auto h-11 px-5 rounded-lg bg-emerald-400 text-black font-bold flex items-center justify-center gap-2 disabled:opacity-40">{busy && stage === 'Discovering…' ? <Loader2 className="w-4 h-4 animate-spin"/> : <Search className="w-4 h-4"/>}Discover</button>
      {readOnlyRepo && <div className="mt-3 p-3 rounded-lg border border-amber-400/20 bg-amber-400/[.05] text-amber-200">Read-only: your GitHub account cannot push to this repo, so the workflow cannot be installed. Sign in as the owner, get write access, or pick a fork.</div>}
      {repoInspection && <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
        <div className="p-2 rounded-lg bg-black/20"><span className="text-slate-600">Branch</span><b className="block text-white font-mono break-all">{repoInspection.defaultBranch}</b></div>
        <div className="p-2 rounded-lg bg-black/20"><span className="text-slate-600">Commit</span><b className="block text-white font-mono">{repoInspection.latestCommitSha?.slice(0,7) || '—'}</b></div>
        <div className="p-2 rounded-lg bg-black/20"><span className="text-slate-600">Workflow</span><b className={`block ${workflow.installed && workflow.upToDate ? 'text-emerald-300' : 'text-amber-300'}`}>{workflow.installed && workflow.upToDate ? 'Installed' : workflow.installed ? 'Updates on build' : 'Installs on build'}</b></div>
        <div className="p-2 rounded-lg bg-black/20"><span className="text-slate-600">Signing</span><b className={`block ${signingReady ? 'text-emerald-300' : 'text-amber-300'}`}>{signing === 'repo' ? 'Repo key' : signingReady ? 'Default key' : 'Key needed'}</b></div>
      </div>}
      {repoInspection && defaultKeystore && signing === 'repo' && <button type="button" disabled={busy} onClick={useDefaultKey} className="mt-2 text-xs text-emerald-300 underline disabled:opacity-40">Replace this repo's key with the WyBuild default key</button>}
      {inspection && <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">{inspection.checks.map(c => <div key={c.id} className={`rounded-lg px-3 py-2 border ${c.level === 'error' ? 'border-rose-500/20 text-rose-300' : c.level === 'warn' ? 'border-amber-500/20 text-amber-200' : 'border-emerald-400/15 text-emerald-200'}`}><div className="flex gap-2 items-center">{c.level === 'ok' ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0"/> : <AlertTriangle className="w-3.5 h-3.5 shrink-0"/>}{c.msg}</div></div>)}</div>}
      {inspection?.pwa && <div className="mt-3 rounded-xl border border-white/[.06] bg-black/20 p-3">
        <div className="flex items-center justify-between gap-2"><div><b className="text-white">PWA credentials discovered</b><p className="text-[11px] text-slate-500 mt-0.5">WyBuild uses the live manifest as the primary source, then fills missing values from the repository.</p></div><span className={`px-2 py-1 rounded-full border text-[10px] ${inspection.pwa.ready ? 'border-emerald-400/20 text-emerald-300' : 'border-amber-400/20 text-amber-300'}`}>{inspection.pwa.ready ? 'PWA READY' : 'PWA NEEDS ATTENTION'}</span></div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2 mt-3">
          <div><span className="text-slate-600">Manifest</span><b className="block text-slate-200 truncate">{inspection.pwa.manifest.url ? new URL(inspection.pwa.manifest.url).pathname : 'Not found'}</b></div>
          <div><span className="text-slate-600">Start URL</span><b className="block text-slate-200 font-mono truncate">{inspection.pwa.manifest.startUrl || '—'}</b></div>
          <div><span className="text-slate-600">Scope</span><b className="block text-slate-200 font-mono truncate">{inspection.pwa.manifest.scope || '—'}</b></div>
          <div><span className="text-slate-600">Service worker</span><b className={`block truncate ${inspection.pwa.serviceWorker.present ? 'text-emerald-300' : 'text-amber-300'}`}>{inspection.pwa.serviceWorker.present ? new URL(inspection.pwa.serviceWorker.url).pathname : 'Not detected'}</b></div>
        </div>
        <div className="flex flex-wrap gap-2 mt-2 text-[10px]">
          <span className="px-2 py-1 rounded border border-white/[.06] text-slate-400">{inspection.pwa.manifest.display}</span>
          <span className="px-2 py-1 rounded border border-white/[.06] text-slate-400">{inspection.pwa.manifest.orientation}</span>
          <span className="px-2 py-1 rounded border border-white/[.06] text-slate-400">Icon {inspection.pwa.icons.primarySize ? `${inspection.pwa.icons.primarySize}px` : 'detected'}</span>
          {inspection.pwa.icons.maskable && <span className="px-2 py-1 rounded border border-emerald-400/15 text-emerald-300">Maskable icon</span>}
          {inspection.pwa.icons.monochrome && <span className="px-2 py-1 rounded border border-emerald-400/15 text-emerald-300">Monochrome icon</span>}
          <span className={`px-2 py-1 rounded border ${inspection.assetlinks.present ? 'border-emerald-400/15 text-emerald-300' : 'border-white/[.06] text-slate-500'}`}>{inspection.assetlinks.present ? `Asset Links: ${inspection.assetlinks.packages.length} package${inspection.assetlinks.packages.length === 1 ? '' : 's'}` : 'Asset Links: not published'}</span>
        </div>
      </div>}
    </section>

    <section className={card}>
      <div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-white font-semibold"><Package className="w-4 h-4 text-emerald-300"/>Automatic app identity</div><span className="text-[10px] text-emerald-300">{editingId ? `EDITING ${(savedProject?.name || cfg.name || 'APP').toUpperCase()}` : 'PACKAGE ID IS FREE'}</span></div>
      <div className="grid sm:grid-cols-2 gap-3 mt-3">
        <div><label className="text-slate-500">App name</label><input className={input} value={cfg.name} onChange={e => set('name', e.target.value)} placeholder="Detected automatically"/></div>
        <div><label className="text-slate-500 flex items-center justify-between gap-2"><span>Package ID</span></label><input className={`${input} font-mono text-emerald-200`} value={cfg.packageId} onChange={e => set('packageId', e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, ''))} placeholder="Generated from your domain" autoCapitalize="none" spellCheck={false}/></div>
        <div><label className="text-slate-500 flex items-center justify-between gap-2"><span>Version</span></label><input className={input} value={cfg.versionName} onChange={e => set('versionName', e.target.value)}/></div>
        <div><label className="text-slate-500">Minimum version code <span className="text-slate-600">(optional)</span></label><input className={`${input} font-mono`} inputMode="numeric" value={cfg.versionCode ?? ''} onChange={e => { const n = Number(e.target.value.replace(/\D/g, '')); set('versionCode', n > 0 ? n : undefined); }} placeholder="Auto: always higher than before"/></div>
        <div><label className="text-slate-500">Launcher name <span className="text-slate-600">(under the icon)</span></label><input className={input} value={cfg.launcherName} onChange={e => set('launcherName', e.target.value)} placeholder="Same as app name"/></div>
        <div><label className="text-slate-500">Icon</label><div className="flex gap-2">{cfg.iconUrl && /^https:\/\//.test(cfg.iconUrl) && <img src={cfg.iconUrl} alt="" className="h-11 w-11 rounded-lg bg-black/40 object-contain shrink-0" onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}/>}<input className={input} value={cfg.iconUrl} onChange={e => set('iconUrl', e.target.value)} placeholder="Detected from manifest"/></div></div>
      </div>
      <p className="text-slate-600 mt-2">The package ID is generated from the domain and reused on future builds so updates keep the same Android identity. You can set your own (like com.yourbrand.app), but changing it on a published app makes Android treat the new build as a different app, so users cannot update to it. The version code rises automatically with each workflow run, so Google Play is less likely to reject an upload as "version code already used". Set a minimum only if Play reports a higher one.</p>
    </section>

    <section className={card}>
      <div className="flex items-center gap-2 text-white font-semibold"><Wrench className="w-4 h-4 text-emerald-300"/>Native features</div>
      <p className="text-slate-500 mt-1">Choose only what your app really uses. WyBuild adds the matching Android declarations; Android still asks users at runtime for sensitive access. Extra permissions that are never used can cause store-review problems.</p>
      <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold text-emerald-200">MORE permissions (contacts, camera, location, audio and nearby devices)</summary><div className="grid sm:grid-cols-2 gap-2 mt-3">{FEATURES.map(f => { const checked = featureState(cfg, f.id); return <button key={f.id} type="button" onClick={() => toggleFeature(f.id)} className={`text-left rounded-xl border p-3 flex gap-3 ${checked ? 'border-emerald-400/30 bg-emerald-400/[.06]' : 'border-white/[.06] bg-black/20'}`}><span className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 ${checked ? 'bg-emerald-400 border-emerald-400 text-black' : 'border-slate-600'}`}>{checked && <Check className="w-3.5 h-3.5"/>}</span><span><b className="text-slate-200 block">{f.label}</b><span className="text-[11px] text-slate-500">{f.hint}</span><span className="text-[10px] text-amber-200/80 block mt-1">Play policy: {f.playPolicy}</span></span></button>; })}</div></details>
      {cfg.androidPermissions.some(p => /READ_MEDIA_(IMAGES|VIDEO)$/.test(p)) && <p role="alert" className="text-amber-300 mt-2">Play policy: broad photo/video access is only allowed when it is core to the app and needs a Play Console declaration. For one-off uploads, remove it and use the system photo picker (<span className="font-mono">WyBuildNative.media.pick()</span> in standalone apps).</p>}
      {(() => { const hints = (inspection?.featureHints || []).filter(id => !featureState(cfg, id)); return hints.length > 0 && <div className="mt-3 p-3 rounded-xl border border-emerald-400/20 bg-emerald-400/[.04] text-emerald-200 flex flex-wrap items-center gap-2"><span>Your site's code appears to use:</span>{hints.map(id => <button key={id} type="button" onClick={() => toggleFeature(id)} className="px-2.5 py-1 rounded-full border border-emerald-400/30 hover:bg-emerald-400/10">+ {FEATURES.find(f => f.id === id)?.label}</button>)}</div>; })()}
    </section>

    <section className={card}>
      <div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-white font-semibold"><Smartphone className="w-4 h-4 text-emerald-300"/>Native app features</div><span className="text-[10px] text-slate-500">{(cfg.shell || 'standalone') === 'twa' ? 'TWA MODE' : 'ENGINE-DEPENDENT'}</span></div>
      <p className="text-slate-500 mt-1">Native capabilities depend on the selected engine. Capacitor source builds bundle <span className="font-mono text-slate-400">window.WyBuildNative</span>; Trusted Web Activity builds have no WyBuildNative bridge. Google Play reviews the app's behaviour, so request only permissions and features the app genuinely uses.</p>
      <>{(cfg.shell || 'standalone') === 'twa' && <p className="text-rose-300 mt-3">INCOMPATIBLE WORKFLOW: Trusted Web Activity cannot expose the WyBuild native bridge. Native options below are marked red and disabled until you switch to Standard / standalone.</p>}
        <p className="mt-2 text-[11px] text-slate-500">WyBuild auto-selects Capacitor + Gradle only when the repository has a package.json build script and produces index.html. Repositories with no buildable web project cannot use the standalone shell; choose Trusted Web Activity for a verified PWA. WyBuild checks engine requirements before packaging and applies Android manifest entries for selected native integrations.</p>
        <details className="mt-3 rounded-xl border border-white/[.06] bg-black/10 p-3"><summary className="cursor-pointer text-sm font-semibold text-emerald-200">MORE backend & sign-in survival settings</summary>
          <p className="mt-2 text-[11px] text-slate-500">A standalone APK has bundled UI but no server behind localhost. Enter your public HTTPS API origin if your app uses a backend. The server must support the selected auth method; WyBuild cannot retrofit your backend's authentication automatically.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-slate-300">API base URL (HTTPS)<input value={cfg.apiBaseUrl || ''} onChange={e => set('apiBaseUrl', e.target.value.trim())} placeholder="https://yourapp.example.com" className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-sm" /></label>
            <label className="text-xs text-slate-300">API path prefixes<input value={(cfg.apiPrefixes || ['/api']).join(', ')} onChange={e => set('apiPrefixes', e.target.value.split(',').map(v => v.trim()).filter(Boolean))} placeholder="/api" className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-sm" /></label>
            <label className="text-xs text-slate-300">Sign-in mode<Select title="Sign-in mode" value={cfg.authMode || 'none'} onChange={v => set('authMode', v as TwaConfig['authMode'])} className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-sm" options={[{ value: 'none', label: 'No native auth handoff' }, { value: 'custom-tab', label: 'Custom Tab (backend must implement return)' }, { value: 'bearer-handoff', label: 'Bearer handoff (backend integration required)' }]} /></label>
            <label className="text-xs text-slate-300">Return URL scheme<input value={cfg.returnScheme || ''} onChange={e => set('returnScheme', e.target.value.trim().toLowerCase())} placeholder="auto from package ID" className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-sm" /></label>
            <label className="text-xs text-slate-300 sm:col-span-2">Web fallback URL<input value={cfg.webFallbackUrl || cfg.webUrl || ''} onChange={e => set('webFallbackUrl', e.target.value.trim())} placeholder="https://yourapp.example.com" className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-sm" /></label>
          </div>
          {repoInspection?.compatReport && <div className="mt-4 rounded-lg border border-white/10 p-3"><div className="flex items-center gap-2"><span className={`rounded px-2 py-1 text-[10px] font-bold ${repoInspection.compatReport.summary.status === 'green' ? 'bg-emerald-400/10 text-emerald-300' : repoInspection.compatReport.summary.status === 'red' ? 'bg-rose-400/10 text-rose-300' : 'bg-amber-400/10 text-amber-300'}`}>{repoInspection.compatReport.summary.status.toUpperCase()}</span><b className="text-xs">Native compatibility report</b><span className="ml-auto text-[10px] text-slate-500">{repoInspection.compatReport.summary.filesScanned} files</span></div><p className="mt-2 text-xs text-slate-400">{repoInspection.compatReport.summary.blocking} blocking · {repoInspection.compatReport.summary.warnings} warnings</p><div className="mt-2 max-h-64 space-y-2 overflow-auto">{repoInspection.compatReport.findings.slice(0, 40).map((f, i) => <div key={`${f.id}-${f.file}-${f.line}-${i}`} className="text-[11px]"><div className={f.level === 'blocking' ? 'text-rose-300' : 'text-amber-200'}>{f.level === 'blocking' ? 'BLOCKING' : 'WARNING'} · {f.file}:{f.line}</div><div className="text-slate-400">{f.message}</div></div>)}</div></div>}
          <label className="mt-4 flex items-start gap-2 text-xs text-slate-300"><input type="checkbox" checked={!!cfg.compatibilityAcknowledged} onChange={e => set('compatibilityAcknowledged', e.target.checked)} className="mt-0.5"/><span><b>I understand, build anyway.</b> I acknowledge that unresolved compatibility findings may cause sign-in, API, deep links or server features to fail. WyBuild records this acknowledgement. This does not guarantee those features will work.</span></label>
        </details>
        <details className="mt-3 rounded-xl border border-white/[.06] bg-black/10 p-3"><summary className="cursor-pointer text-sm font-semibold text-emerald-200">MORE native features and integrations</summary><p className="text-[11px] text-slate-500 mt-2">Expand only the capabilities your app actually uses. WyBuild checks engine compatibility before building.</p><div className="grid sm:grid-cols-2 gap-2 mt-3">{NATIVE_OPT_IN.map(f => { const on = (cfg.nativeFeatures || []).includes(f.id); const compat = nativeFeatureCompatibility(f.id, cfg.shell || 'standalone', repoInspection?.nativeBuild); return <button key={f.id} type="button" aria-disabled={!compat.ok} title={compat.reason} onClick={() => { if (!compat.ok && !on) { window.alert(`${compat.label}: ${compat.reason}`); return; } set('nativeFeatures', on ? (cfg.nativeFeatures || []).filter(x => x !== f.id) : [...(cfg.nativeFeatures || []), f.id]); }} className={`text-left rounded-xl border p-3 flex gap-3 ${!compat.ok ? 'border-rose-500/40 bg-rose-500/[.06]' : on ? 'border-emerald-400/40 bg-emerald-400/[.06]' : 'border-emerald-400/20 bg-emerald-400/[.025]'}`}><span className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 ${!compat.ok ? 'border-rose-400 text-rose-300' : on ? 'bg-emerald-400 border-emerald-400 text-black' : 'border-emerald-400/50 text-emerald-300'}`}>{!compat.ok ? <XCircle className="w-3.5 h-3.5"/> : on ? <Check className="w-3.5 h-3.5"/> : <CheckCircle2 className="w-3.5 h-3.5"/>}</span><span className="min-w-0"><b className="text-slate-200 block">{f.label}<span className={`ml-2 inline-flex rounded border px-1.5 py-0.5 align-middle text-[9px] font-bold ${compat.ok ? 'border-emerald-300/20 bg-emerald-300/[.06] text-emerald-200' : 'border-rose-300/20 bg-rose-300/[.06] text-rose-200'}`}>{compat.ok ? 'COMPATIBLE' : 'INCOMPATIBLE'}</span></b><span className="text-[11px] text-slate-500 block mt-1">{f.hint}</span><span className={`text-[10px] block mt-1 ${compat.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{compat.reason}</span></span></button>; })}</div>
        <p className="text-[11px] text-slate-500 mt-3 mb-1">Capacitor source-build bridge (when the source build succeeds)</p>
        <div className="grid sm:grid-cols-2 gap-2">{CAPACITOR_NATIVE.map(label => <div key={label} className="rounded-xl border border-white/[.06] bg-black/20 p-3 flex gap-3"><span className="w-5 h-5 rounded border border-emerald-400/40 bg-emerald-400/10 text-emerald-300 flex items-center justify-center shrink-0"><Check className="w-3.5 h-3.5"/></span><span className="text-[11px] text-slate-400">{label}</span></div>)}</div>
        <details className="mt-3"><summary className="cursor-pointer text-[11px] text-slate-500">Not available in any current build</summary><div className="grid sm:grid-cols-2 gap-2 mt-2">{NATIVE_NOT_IN_CAPACITOR.map(f => <div key={f.id} className="rounded-xl border border-white/[.06] bg-black/20 p-3 flex gap-3"><span className="w-5 h-5 rounded border border-slate-500/40 bg-slate-500/10 text-slate-400 flex items-center justify-center shrink-0"><XCircle className="w-3.5 h-3.5"/></span><span><b className="text-slate-300 block">{f.label}</b><span className="text-[11px] text-slate-500">{f.hint}</span></span></div>)}</div></details>
        <p className="text-slate-600 mt-3">Google Play judges whether the app is more than a website and whether each declared permission is used. Add the script to your site and use these features in real screens; do not enable features you will not use.</p></details>
      </>
    </section>

    <section className={card}>
      <div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-white font-semibold"><Sparkles className="w-4 h-4 text-emerald-300"/>WyBuild Integration Engine</div></div>
      <p className="text-slate-500 mt-1">WyBuild uses deterministic, version-aware integration templates and repository checks; no AI provider is called. Supported native plugins are added only when the project version can be detected. Provider credentials and server-side services must be configured securely. Review the atomic commit, rebuild, and test on a device; a source commit is not proof the APK works.</p>
      <div className="grid sm:grid-cols-2 gap-3 mt-3"><div><label className="text-slate-400 text-xs block mb-1">Integration to add</label><Select title="Integration to add" className={input} value={apiIntegrationId} onChange={v => { setApiIntegrationId(v); setApiIntegrationStatus('needs-update'); setApiIntegrationResult(null); setApiIntegrationError(''); }} options={[{ value: 'rest_api', label: 'REST API client' }, { value: 'firebase_auth', label: 'Firebase Authentication' }, { value: 'analytics', label: 'Privacy-conscious analytics' }, { value: 'payments', label: 'Payment provider checkout (safe client layer)' }, { value: 'push_notifications', label: 'Push notifications' }, { value: 'contacts', label: 'Contacts / contact picker' }, { value: 'native_downloads', label: 'Native downloads / save files' }, { value: 'native_camera', label: 'Native camera / photo picker' }, { value: 'native_share', label: 'Native share sheet' }, { value: 'file_uploads', label: 'File picker / uploads' }, { value: 'geolocation', label: 'Geolocation' }, { value: 'offline_cache', label: 'Offline cache' }, { value: 'notifications_local', label: 'Local notifications' }, { value: 'device_info', label: 'Device information' }, { value: 'network_status', label: 'Network status events' }, { value: 'haptics', label: 'Haptic feedback' }, { value: 'clipboard', label: 'Clipboard' }]} /></div><div><label className="text-slate-400 text-xs block mb-1">Optional requirements</label><input className={input} value={apiIntegrationGoal} onChange={e => setApiIntegrationGoal(e.target.value)} maxLength={1200} placeholder="e.g. add to profile screen, use existing backend" /></div></div>
      {(() => { const c = integrationCompatibility(apiIntegrationId, cfg.shell || 'standalone', repoInspection?.nativeBuild); return <div className={`mt-3 rounded-lg border p-3 ${c.ok ? 'border-emerald-400/30 bg-emerald-400/[.04]' : 'border-rose-500/40 bg-rose-500/[.06]'}`}><b className={`text-[11px] ${c.ok ? 'text-emerald-200' : 'text-rose-200'}`}>{c.ok ? '✓ ' : '✕ '}{c.label}</b><p className={`text-[11px] mt-1 ${c.ok ? 'text-emerald-100/70' : 'text-rose-100/80'}`}>{c.reason}</p></div>; })()}
      <div className="mt-3 flex flex-wrap items-center gap-3"><button type="button" disabled={apiIntegrationBusy || apiIntegrationStatus === 'current' || !repo || !integrationCompatibility(apiIntegrationId, cfg.shell || 'standalone', repoInspection?.nativeBuild).ok} onClick={() => void runApiIntegration()} className={`rounded-lg px-4 py-2.5 text-sm font-bold disabled:opacity-50 flex items-center gap-2 ${apiIntegrationStatus === 'current' ? 'bg-emerald-400/10 border border-emerald-400/30 text-emerald-200 cursor-not-allowed' : 'bg-emerald-400 text-slate-950'}`}>{apiIntegrationBusy ? <Loader2 className="w-4 h-4 animate-spin"/> : apiIntegrationStatus === 'current' ? <CheckCircle2 className="w-4 h-4"/> : <Sparkles className="w-4 h-4"/>}{apiIntegrationBusy ? 'Checking integration…' : apiIntegrationStatus === 'current' ? 'Integration current' : 'Install / update integration'}</button><span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold ${apiIntegrationBusy || apiIntegrationStatus === 'unknown' ? 'border-slate-500/30 bg-slate-500/10 text-slate-300' : apiIntegrationStatus === 'current' ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200' : 'border-amber-400/30 bg-amber-400/10 text-amber-200'}`}>{apiIntegrationBusy || apiIntegrationStatus === 'unknown' ? 'CHECKING' : apiIntegrationStatus === 'current' ? 'CURRENT' : 'OUTDATED / UPDATE NEEDED'}</span><span className="text-[11px] text-slate-500">Target: {repo || 'select a repository'}{repoInspection?.defaultBranch ? ` · ${repoInspection.defaultBranch}` : ''}</span></div>
      {apiIntegrationError && <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">{apiIntegrationError}</div>}
      {apiIntegrationResult && <div className="mt-3 rounded-lg border border-emerald-400/20 bg-emerald-400/[.04] p-3 space-y-2"><b className="text-sm text-emerald-200">{apiIntegrationResult.applied ? 'Integration committed to GitHub' : 'No code changes committed'}</b><p className="text-xs text-slate-300">{apiIntegrationResult.summary}</p>{apiIntegrationResult.fixes?.map((f: any) => <a key={f.path} className="block text-xs text-emerald-300 underline break-all" href={f.commit || '#'} target="_blank" rel="noreferrer">{f.path} — {f.reason}</a>)}{apiIntegrationResult.requiresSecrets && <p className="text-xs text-amber-200">This integration may require provider credentials or environment configuration. Never put private API keys in frontend source code.</p>}{apiIntegrationResult.manualSteps?.length > 0 && <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">{apiIntegrationResult.manualSteps.map((step: string, i: number) => <li key={i}>{step}</li>)}</ul>}{apiIntegrationResult.detectedCapabilities?.length > 0 && <div className="text-xs text-slate-300"><b>Detected capabilities</b><ul className="list-disc pl-5 mt-1">{apiIntegrationResult.detectedCapabilities.map((note: string, i: number) => <li key={i}>{note}</li>)}</ul></div>}{apiIntegrationResult.verificationChecks?.length > 0 && <div className="text-xs text-slate-300"><b>Verification checklist</b><ul className="list-disc pl-5 mt-1">{apiIntegrationResult.verificationChecks.map((note: string, i: number) => <li key={i}>{note}</li>)}</ul></div>}<p className="text-[11px] text-amber-200">{apiIntegrationResult.verificationMessage || 'Source changes are not yet build-verified. Run a new build and test the feature on a device.'}</p><div className="text-[10px] text-slate-500">Engine: {apiIntegrationResult.engine || 'WyBuild Deterministic Engine'}</div></div>}
    </section>

    <section className={card}>
      <div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-white font-semibold"><Link2 className="w-4 h-4 text-emerald-300"/>Link handling</div><span className="text-[10px] text-slate-500">{linkRules.length ? `${linkRules.length} RULE${linkRules.length === 1 ? '' : 'S'}` : 'DEFAULT'}</span></div>
      <p className="text-slate-500 mt-1">Choose what happens when someone taps a link in the app. Links on your own site always stay inside the app. Add a domain, a custom domain, or a link type such as <span className="font-mono text-slate-400">tel:</span>. The first matching rule wins.</p>
      <div className="grid sm:grid-cols-3 gap-2 mt-3">{LINK_MODES.map(m => <div key={m.id} className="rounded-xl border border-white/[.06] bg-black/20 p-3"><b className="text-slate-200 block">{m.label}</b><span className="text-[11px] text-slate-500">{m.hint}</span></div>)}</div>
      {linkRules.map((rule, i) => { const err = rule.pattern.trim() ? checkLinkRule(rule) : ''; return <div key={i} className={`mt-2 rounded-xl border p-3 ${err ? 'border-rose-500/30' : 'border-white/[.06]'} bg-black/20`}>
        <div className="flex gap-2">
          <input className={`${input} font-mono`} value={rule.pattern} onChange={e => changeRule(i, { pattern: e.target.value })} placeholder="shop.example.com  ·  *.example.com/docs  ·  tel:" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="Domain or link type"/>
          <button type="button" onClick={() => setRules(linkRules.filter((_, j) => j !== i))} className="px-2 text-slate-500 hover:text-rose-400 shrink-0" aria-label="Remove rule"><XCircle className="w-4 h-4"/></button>
        </div>
        <div className="grid grid-cols-3 gap-2 mt-2">{LINK_MODES.map(m => { const on = rule.mode === m.id; return <button key={m.id} type="button" onClick={() => changeRule(i, { mode: m.id })} className={`h-10 rounded-lg border font-semibold ${on ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200' : 'border-white/[.08] text-slate-400'}`}>{m.label}</button>; })}</div>
        {err && <p className="text-rose-300 mt-2">{err}</p>}
      </div>; })}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => addRule()} disabled={linkRules.length >= 30} className="h-10 px-4 rounded-lg border border-emerald-400/30 text-emerald-300 disabled:opacity-40">+ Add link</button>
        {LINK_PRESETS.filter(pr => !linkRules.some(r => r.pattern.toLowerCase() === pr.pattern)).map(pr => <button key={pr.pattern} type="button" onClick={() => addRule(pr.pattern, pr.mode)} className="h-10 px-3 rounded-full border border-white/[.08] text-slate-400 hover:text-slate-200">+ {pr.label}</button>)}
      </div>
      {(cfg.shell || 'standalone') !== 'twa' && <p className="text-slate-600 mt-3">The standalone app enforces these rules inside the app: internal links stay in the app with no bar, external links open in the phone's browser, other links go to Android. No script is needed on your website. Sign-in pages (for example accounts.google.com) must be added as internal to stay in the app.</p>}
      {(cfg.shell || 'standalone') === 'twa' && hasMode('internal') && <p className="text-slate-600 mt-3">Internal domains are added as trusted domains and verified app links, so tapping a link to them anywhere on the phone opens this app. Publish the build's assetlinks.json on <b className="text-slate-500">each</b> internal domain (the post-build check lists any that are missing).</p>}
      {(cfg.shell || 'standalone') === 'twa' && (hasMode('external') || hasMode('other')) && <p className="text-slate-600 mt-2">External and Other rules are applied by <span className="font-mono text-slate-500">wybuild-links.js</span>, which the build produces for you: add it to your website with <span className="font-mono text-slate-500">&lt;script src="/wybuild-links.js" defer&gt;</span>. Android's Trusted Web Activity cannot intercept those taps by itself.</p>}
      {!linkRules.length && <p className="text-slate-600 mt-3">{(cfg.shell || 'standalone') === 'twa' ? 'No rules: your site stays in the app and other sites open in an in-app browser tab.' : "No rules: your site stays in the app and other websites open in the phone's browser."}</p>}
    </section>

    <section className={card}>
      <div className="flex items-center gap-2 text-white font-semibold"><Smartphone className="w-4 h-4 text-emerald-300"/>Screen &amp; gestures</div>
      <p className="text-slate-500 mt-1">Built into the selected Capacitor or TWA APK/AAB at build time. Choose the build workflow above to switch engines.</p>
      <div className="grid sm:grid-cols-3 gap-2 mt-3">{SCREEN_MODES.map(m => { const on = (cfg.display === 'minimal-ui' ? 'standalone' : cfg.display) === m.id; return <button key={m.id} type="button" onClick={() => set('display', m.id)} className={`text-left rounded-xl border p-3 ${on ? 'border-emerald-400/30 bg-emerald-400/[.06]' : 'border-white/[.06] bg-black/20'}`}><b className="text-slate-200 block">{m.label}</b><span className="text-[11px] text-slate-500">{m.hint}</span></button>; })}</div>
      <button type="button" onClick={() => set('predictiveBack', !cfg.predictiveBack)} className={`mt-2 w-full text-left rounded-xl border p-3 flex gap-3 ${cfg.predictiveBack ? 'border-emerald-400/30 bg-emerald-400/[.06]' : 'border-white/[.06] bg-black/20'}`}><span className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 ${cfg.predictiveBack ? 'bg-emerald-400 border-emerald-400 text-black' : 'border-slate-600'}`}>{cfg.predictiveBack && <Check className="w-3.5 h-3.5"/>}</span><span><b className="text-slate-200 block">Predictive back gesture</b><span className="text-[11px] text-slate-500">Android 13+ shows the back-swipe preview animation. Older phones ignore it.</span></span></button>
      <div className="mt-3"><label className="text-slate-500">Google Play app-signing SHA-256 <span className="text-slate-600">(optional)</span></label><input className={`${input} font-mono`} value={cfg.playSigningFingerprint || ''} onChange={e => set('playSigningFingerprint', e.target.value.trim())} placeholder="Play Console → Setup → App signing → SHA-256"/></div>
      {(cfg.shell || 'standalone') === 'twa'
        ? <p className="text-slate-600 mt-2">Fullscreen hides the status bar, navigation bar and address bar like a native app, but only while Android can verify your site. WyBuild checks this after every build and reports it in the run summary. Publish the build's assetlinks.json at /.well-known/assetlinks.json; if the app is installed from Google Play, add the Play app-signing fingerprint above, otherwise the browser address bar comes back. Switch to the Standalone app to remove this dependency.</p>
        : <p className="text-slate-600 mt-2">The standalone app never shows an address bar. Fullscreen also hides the status and navigation bars (swipe from an edge to peek). File upload, downloads, camera, microphone, location, fullscreen video, an offline screen and the back button are handled natively. Browser Web Push and Play Billing need the Trusted Web Activity shell; the standalone app offers app-triggered notifications through <span className="font-mono text-slate-500">WyBuildPush.notify()</span>.</p>}
    </section>

    <section className={card}>
      <div className="flex items-center gap-2 text-white font-semibold"><Wrench className="w-4 h-4 text-emerald-300"/>More app info</div>
      <p className="text-slate-500 mt-1">Colors, start page, orientation, Android version support, extra trusted domains and shortcuts. Change anything, then rebuild.</p>
      <div className="grid sm:grid-cols-2 gap-3 mt-3">
        <div><label className="text-slate-500">Theme color</label><div className="flex gap-2"><ColorSwatchButton title="Theme color" fallback="#0f172a" value={cfg.themeColor} onChange={v => set('themeColor', v)} /><input className={`${input} font-mono`} value={cfg.themeColor} onChange={e => set('themeColor', e.target.value)}/></div></div>
        <div><label className="text-slate-500">Background (splash) color</label><div className="flex gap-2"><ColorSwatchButton title="Background (splash) color" fallback="#ffffff" value={cfg.backgroundColor} onChange={v => set('backgroundColor', v)} /><input className={`${input} font-mono`} value={cfg.backgroundColor} onChange={e => set('backgroundColor', e.target.value)}/></div></div>
        <div><label className="text-slate-500">Start URL</label><input className={`${input} font-mono`} value={cfg.startUrl} onChange={e => set('startUrl', e.target.value)} placeholder="/"/></div>
        <div><label className="text-slate-500">Orientation</label><Select title="Orientation" className={input} value={cfg.orientation} onChange={v => set('orientation', v as TwaConfig['orientation'])} options={[{ value: 'default', label: 'Any (follow the phone)' }, { value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }]} /></div>
        <div className="sm:col-span-2"><label className="text-slate-500">Size budget in MB (optional, warns only)</label><input className={input} type="number" min={1} max={2000} value={cfg.sizeBudgetMb || ''} onChange={e => set('sizeBudgetMb', Number(e.target.value) || undefined)} /></div>
        <div className="sm:col-span-2"><label className="text-slate-500">Privacy policy URL (HTTPS)</label><input className={input} value={cfg.privacyPolicyUrl || ''} onChange={e => set('privacyPolicyUrl', e.target.value.trim())} placeholder="https://yourdomain.com/privacy" /></div>
        <div><label className="text-slate-500">Minimum Android version</label><Select title="Minimum Android version" className={input} value={String(cfg.minSdkVersion)} onChange={v => set('minSdkVersion', Number(v))} options={[[24, 'Android 7.0 (API 24)'], [26, 'Android 8.0 (API 26)'], [29, 'Android 10 (API 29)'], [31, 'Android 12 (API 31)']].map(([v, l]) => ({ value: String(v), label: String(l) }))} /></div>
      <section className="rounded-xl border border-white/[.08] bg-black/20 p-4 space-y-3">
        <div><b className="text-white text-sm">Android build quality</b><p className="text-[11px] text-slate-500 mt-1">Applied to Capacitor builds. A committed android/ project remains the source of truth; incompatible native settings fail instead of being overwritten.</p></div>
        <div className="grid sm:grid-cols-2 gap-2">
          <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={cfg.minifyEnabled !== false} onChange={e => set('minifyEnabled', e.target.checked)} /> R8 code shrinking / minification</label>
          <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={cfg.shrinkResources !== false} onChange={e => set('shrinkResources', e.target.checked)} /> Resource shrinking</label>
          <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={!!cfg.debugVariant} onChange={e => set('debugVariant', e.target.checked)} /> Also produce debug APK</label>
          <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={cfg.qualityGates !== false} onChange={e => set('qualityGates', e.target.checked)} /> Run source + Android quality gates</label>
          <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={cfg.emulatorSmokeTest !== false} onChange={e => set('emulatorSmokeTest', e.target.checked)} /> Run API 34 emulator smoke test</label>
          <label className="flex items-center gap-2 text-xs text-amber-200"><input type="checkbox" checked={!!cfg.allow16kPageSizeOverride} onChange={e => set('allow16kPageSizeOverride', e.target.checked)} /> Temporary 16 KB alignment override</label>
          <label className="flex items-center gap-2 text-xs text-amber-200"><input type="checkbox" checked={!!cfg.allowLoopbackCleartext} onChange={e => set('allowLoopbackCleartext', e.target.checked)} /> Allow cleartext only to localhost / emulator loopback</label>
        </div>
        <div><label className="text-xs text-slate-400 block mb-1">Android product flavor / variant <span className="text-slate-600">(optional)</span></label><input className={input} value={cfg.androidVariant || ''} onChange={e => set('androidVariant', e.target.value.replace(/[^A-Za-z0-9]/g, ''))} placeholder="e.g. demo or freeDemo"/><p className="text-[10px] text-slate-500 mt-1">Leave blank for the standard release variant or a single auto-detected flavor. Required when the project exposes multiple release flavors.</p></div>
        <div><label className="text-xs text-slate-400 block mb-2">Android ABIs</label><div className="flex flex-wrap gap-3">{['arm64-v8a','armeabi-v7a','x86_64'].map(abi => <label key={abi} className="flex items-center gap-1.5 text-xs text-slate-300"><input type="checkbox" checked={(cfg.abiFilters || ['arm64-v8a']).includes(abi)} onChange={e => { const next = (cfg.abiFilters || ['arm64-v8a']).filter(x => x !== abi); if (e.target.checked) next.push(abi); if (!next.length) return; set('abiFilters', next); }} />{abi}</label>)}</div><p className="text-[10px] text-slate-500 mt-1">arm64-v8a is required for Play release. At least one ABI must remain selected.</p></div>
      </section>
        <div><label className="text-slate-500">Output</label><Select title="Output" className={input} value={cfg.output} onChange={v => set('output', v as TwaConfig['output'])} options={[{ value: 'both', label: 'APK + AAB' }, { value: 'apk', label: 'APK only' }, { value: 'aab', label: 'AAB only (Google Play)' }]} /></div>
      </div>
      <div className="mt-3"><label className="text-slate-500">Extra trusted domains <span className="text-slate-600">(one per line, https://…)</span></label><textarea rows={2} className="w-full bg-[#050707] border border-white/[.08] rounded-lg px-3 py-2 text-white font-mono focus:border-emerald-400/50 focus:outline-none" value={cfg.additionalTrustedOrigins.join('\n')} onChange={e => set('additionalTrustedOrigins', e.target.value.split('\n').map(x => x.trim()).filter(Boolean))} placeholder="https://auth.yourapp.com"/></div>
      <div className="mt-3">
        <div className="flex items-center justify-between"><label className="text-slate-500">App shortcuts <span className="text-slate-600">(long-press the icon)</span></label>{cfg.shortcuts.length < 4 && <button type="button" onClick={() => set('shortcuts', [...cfg.shortcuts, { name: '', shortName: '', url: '/' }])} className="text-emerald-300">+ Add</button>}</div>
        {cfg.shortcuts.map((sc, i) => <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 mt-2">
          <input className={input} placeholder="Name" value={sc.name} onChange={e => set('shortcuts', cfg.shortcuts.map((x, j) => j === i ? { ...x, name: e.target.value } : x))}/>
          <input className={input} placeholder="Short name" value={sc.shortName} onChange={e => set('shortcuts', cfg.shortcuts.map((x, j) => j === i ? { ...x, shortName: e.target.value } : x))}/>
          <input className={`${input} font-mono`} placeholder="/path" value={sc.url} onChange={e => set('shortcuts', cfg.shortcuts.map((x, j) => j === i ? { ...x, url: e.target.value } : x))}/>
          <button type="button" onClick={() => set('shortcuts', cfg.shortcuts.filter((_, j) => j !== i))} className="px-2 text-slate-500 hover:text-rose-400"><XCircle className="w-4 h-4"/></button>
        </div>)}
      </div>
    </section>

    {repoInspection && latestBuild && <section className={card}>
      <div className="flex items-center gap-2 text-white font-semibold"><RefreshCw className="w-4 h-4 text-emerald-300"/>Build status</div>
      <div className="mt-3 flex flex-wrap gap-2">
        {chip(!sourceChanged, 'Repo build source current', 'APK outdated: repo changed')}
        {chip(!settingsChanged, 'Build settings current', 'APK outdated: settings changed')}
        {chip(buildCurrent, 'APK current', 'Build required')}
      </div>
    </section>}

    {needKey && <section className="rounded-2xl border border-amber-400/25 bg-amber-400/[.04] p-4 sm:p-5 space-y-3">
      <div className="flex items-center gap-2 text-amber-200 font-semibold"><KeyRound className="w-4 h-4"/>One-time signing key for {repo}</div>
      <p className="text-slate-400">No usable release keystore is available for this repo. {repoInspection?.signingProblem ? <span className="text-amber-200">The WyBuild default key was not used: {repoInspection.signingProblem} Fix it in Vercel and redeploy, and no repo will ask again. </span> : defaultKeystore ? '' : 'To skip this for every repo, set WB_KEYSTORE_* in the WyBuild Vercel environment. '}Or upload a key for this repo only; the build then starts automatically.</p>
      <KeystoreForm repos={[repo]} defaultRepo={repo} onCancel={() => setNeedKey(false)} onDone={() => { setNeedKey(false); void discoverRepo(repo, true).then(() => build()); }}/>
    </section>}

    {error && <div className="p-3 rounded-xl border border-rose-500/20 bg-rose-500/[.05] text-rose-300 flex gap-2"><XCircle className="w-4 h-4 shrink-0"/><span className="break-words min-w-0">{error}</span></div>}
    <div className="sticky bottom-0 -mx-3 sm:mx-0 px-3 sm:px-0 py-3 bg-gradient-to-t from-[#030505] via-[#030505]/95 to-transparent flex flex-col sm:flex-row sm:items-center sm:justify-end gap-2">
      {!busy && missing && <span className="text-slate-500 sm:mr-2">{missing} to build.</span>}
      {busy && stage && <span className="text-emerald-300 sm:mr-2 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin"/>{stage}</span>}
      <button onClick={build} disabled={busy || !!missing} className="px-5 h-12 rounded-lg bg-emerald-400 text-black font-bold flex items-center justify-center gap-2 disabled:opacity-40">{busy ? <Loader2 className="w-4 h-4 animate-spin"/> : <Play className="w-4 h-4 fill-current"/>}Build {cfg.output === 'aab' ? 'AAB' : cfg.output === 'apk' ? 'APK' : 'APK + AAB'}</button>
    </div>
  </div>;
};
