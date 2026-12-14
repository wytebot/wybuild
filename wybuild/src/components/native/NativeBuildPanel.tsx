import { useEffect, useState } from 'react';
import { api, NativeAppSpec, NativeScreen } from '../../services/api';
import { Select } from '../ui/Select';

type Kind = NativeScreen['kind'];
type Form = {
  appName: string; packageId: string; versionName: string; versionCode: string; minSdk: string; themeSeed: string; screens: NativeScreen[];
};

const newScreen = (n: number): NativeScreen => ({ id: `screen${n}`, title: `Screen ${n}`, kind: 'text', body: '' });

const toSpec = (form: Form): NativeAppSpec => ({
  appName: form.appName.trim(),
  packageId: form.packageId.trim(),
  versionName: form.versionName.trim(),
  versionCode: Number(form.versionCode),
  minSdk: Number(form.minSdk),
  themeSeed: form.themeSeed.trim(),
  screens: form.screens.map((s) => ({
    id: s.id.trim(),
    title: s.title.trim(),
    kind: s.kind,
    body: s.kind === 'text' ? s.body : undefined,
    label: s.kind === 'counter' ? s.label : undefined,
    items: s.kind === 'list' ? (s.items ?? []) : undefined,
  })),
});

/**
 * Native app builder. Produces a Kotlin and Jetpack Compose app with no WebView.
 * Current versions support text, counter and list screens, up to 4 screens.
 */
export function NativeBuildPanel({ repo, branch, onStarted, paused }: { repo: string; branch: string; onStarted?: () => void; paused?: boolean }) {
  const [form, setForm] = useState<Form>({
    appName: '', packageId: '', versionName: '1.0.0', versionCode: '1', minSdk: '26', themeSeed: '#006A5D',
    screens: [{ ...newScreen(1), id: 'home', title: 'Home' }],
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [started, setStarted] = useState(false);
  const [wf, setWf] = useState<{ installed: boolean; upToDate: boolean } | null>(null);
  const [wfBusy, setWfBusy] = useState(false);
  const [wfError, setWfError] = useState('');

  const checkWorkflow = async () => {
    try {
      setWf(await api.workflow(repo, branch, 'native'));
    } catch (e) {
      setWfError(e instanceof Error ? e.message : 'Could not check the native workflow.');
    }
  };

  useEffect(() => {
    setWf(null);
    setWfError('');
    if (repo && branch) void checkWorkflow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, branch]);

  const installWorkflow = async () => {
    setWfError('');
    setWfBusy(true);
    try {
      await api.installWorkflow(repo, branch, 'native');
      await checkWorkflow();
    } catch (e) {
      setWfError(e instanceof Error ? e.message : 'Could not install the native workflow.');
    } finally {
      setWfBusy(false);
    }
  };

  const update = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const updateScreen = (i: number, patch: Partial<NativeScreen>) =>
    update({ screens: form.screens.map((s, idx) => (idx === i ? { ...s, ...patch } : s)) });

  const addScreen = () => {
    if (form.screens.length >= 4) return;
    update({ screens: [...form.screens, newScreen(form.screens.length + 1)] });
  };
  const removeScreen = (i: number) => update({ screens: form.screens.filter((_, idx) => idx !== i) });

  const start = async () => {
    setError('');
    setBusy(true);
    try {
      await api.nativeBuild(repo, branch, toSpec(form));
      setStarted(true);
      onStarted?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the native build.');
    } finally {
      setBusy(false);
    }
  };

  const field = 'w-full h-10 px-3 rounded-md bg-black/30 border border-white/10 text-white text-sm';

  return (
    <section className="space-y-4">
      <div>
        <h3 className="text-white font-semibold">Native Android app (no WebView)</h3>
        <p className="text-xs text-slate-400">Builds a Kotlin and Jetpack Compose app. Current versions support text, counter and list screens, up to 4 screens.</p>
      </div>

      <label className="block text-xs text-slate-400">App name
        <input className={field} value={form.appName} onChange={(e) => update({ appName: e.target.value })} maxLength={30} />
      </label>
      <label className="block text-xs text-slate-400">Package id
        <input className={`${field} font-mono`} value={form.packageId} onChange={(e) => update({ packageId: e.target.value })} placeholder="com.yourbrand.app" />
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="block text-xs text-slate-400">Version
          <input className={field} value={form.versionName} onChange={(e) => update({ versionName: e.target.value })} />
        </label>
        <label className="block text-xs text-slate-400">Version code
          <input className={field} inputMode="numeric" value={form.versionCode} onChange={(e) => update({ versionCode: e.target.value })} />
        </label>
        <label className="block text-xs text-slate-400">Min Android
          <input className={field} inputMode="numeric" value={form.minSdk} onChange={(e) => update({ minSdk: e.target.value })} />
        </label>
      </div>
      <label className="block text-xs text-slate-400">Theme colour
        <input className={`${field} font-mono`} value={form.themeSeed} onChange={(e) => update({ themeSeed: e.target.value })} />
      </label>

      {form.screens.map((s, i) => (
        <div key={i} className="rounded-lg border border-white/10 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-slate-300">Screen {i + 1}</span>
            {form.screens.length > 1 && <button type="button" onClick={() => removeScreen(i)} className="text-xs text-rose-300">Remove</button>}
          </div>
          <input className={field} value={s.title} onChange={(e) => updateScreen(i, { title: e.target.value })} placeholder="Title" />
          <input className={`${field} font-mono`} value={s.id} onChange={(e) => updateScreen(i, { id: e.target.value.toLowerCase() })} placeholder="id (letters and digits)" />
          <Select
            ariaLabel="Screen type"
            value={s.kind}
            onChange={(v) => updateScreen(i, { kind: v as Kind })}
            options={[
              { value: 'text', label: 'Text' },
              { value: 'counter', label: 'Counter' },
              { value: 'list', label: 'List' },
            ]}
          />
          {s.kind === 'text' && <textarea className={`${field} h-24 py-2`} value={s.body ?? ''} onChange={(e) => updateScreen(i, { body: e.target.value })} placeholder="Text to show" />}
          {s.kind === 'counter' && <input className={field} value={s.label ?? ''} onChange={(e) => updateScreen(i, { label: e.target.value })} placeholder="Counter label, e.g. Items counted" />}
          {s.kind === 'list' && <textarea className={`${field} h-24 py-2`} value={(s.items ?? []).join('\n')} onChange={(e) => updateScreen(i, { items: e.target.value.split('\n').filter(Boolean) })} placeholder="One item per line" />}
        </div>
      ))}

      {form.screens.length < 4 && <button type="button" onClick={addScreen} className="text-xs text-emerald-300 underline">Add screen</button>}

      <div className="rounded-lg border border-white/10 p-3 space-y-2">
        <p className="text-xs text-slate-300">
          {wf === null ? 'Checking the native build workflow…'
            : !wf.installed ? 'The native build workflow is not in this repository yet.'
            : wf.upToDate ? 'The native build workflow is installed and up to date.'
            : 'The native build workflow is installed but needs an update.'}
        </p>
        {wf && (!wf.installed || !wf.upToDate) && (
          <button type="button" disabled={wfBusy} onClick={installWorkflow}
            className="w-full h-10 rounded-md border border-emerald-400/40 text-emerald-300 text-sm font-semibold disabled:opacity-50">
            {wfBusy ? 'Installing…' : wf.installed ? 'Update native workflow' : 'Install native workflow'}
          </button>
        )}
        {wfError && <p role="alert" className="text-xs text-rose-300">{wfError}</p>}
      </div>

      {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
      {started && <p className="text-xs text-emerald-300">Native build started. Open Builds to follow it and download the APK and AAB.</p>}

      {paused && <p role="status" className="text-amber-300">Native app builds are paused for maintenance. Please try again later.</p>}
      <button type="button" disabled={paused || busy || !form.appName || !form.packageId} onClick={start}
        className="w-full h-10 rounded-md bg-emerald-400 text-black text-sm font-bold disabled:opacity-50">
        {busy ? 'Starting…' : 'Build native app'}
      </button>
    </section>
  );
}
