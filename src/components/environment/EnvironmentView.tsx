import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff, Loader2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { api, type RepoEnv, type RepoEnvKind } from '../../services/api';
import { Select } from '../ui/Select';
import { Sheet } from '../ui/Sheet';

type Editor = { kind: RepoEnvKind; name: string; value: string; create: boolean };
type Removal = { kind: RepoEnvKind; name: string };

const field = 'w-full px-3 rounded-lg bg-black/30 border border-white/10 text-white font-mono text-sm';
const iconButton = 'h-10 w-10 shrink-0 rounded-lg flex items-center justify-center text-slate-400 hover:bg-white/[.05] hover:text-white';
const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');
const updated = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `Updated ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

const Section: React.FC<{ title: string; note: string; count?: number; addLabel: string; onAdd: () => void; disabled: boolean; empty: string; children: React.ReactNode }> =
  ({ title, note, count, addLabel, onAdd, disabled, empty, children }) => (
    <section aria-label={title} className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-white">{title}{count !== undefined && <span className="ml-2 text-sm font-normal text-slate-500">{count}</span>}</h2>
          <p className="text-xs text-slate-500 mt-1">{note}</p>
        </div>
        <button type="button" onClick={onAdd} disabled={disabled} className="h-10 px-3 rounded-lg bg-emerald-400 text-black font-bold text-xs flex items-center gap-1.5 disabled:opacity-40">
          <Plus className="w-4 h-4" />{addLabel}
        </button>
      </div>
      <div className="rounded-xl border border-white/[.06] bg-white/[.015] divide-y divide-white/[.05]">
        {count === 0 ? <p className="p-4 text-sm text-slate-500">{empty}</p> : children}
      </div>
    </section>
  );

export const EnvironmentView: React.FC = () => {
  const { repos, reposLoading, selectedRepo, showToast } = useApp();
  const pushable = repos.filter((r) => r.canPush).map((r) => r.fullName);
  const [picked, setPicked] = useState('');
  const repo = [picked, selectedRepo].find((r) => r && pushable.includes(r)) || pushable[0] || '';

  const [data, setData] = useState<{ repo: string; env: RepoEnv } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheetError, setSheetError] = useState('');
  const [reveal, setReveal] = useState(false);
  const [copied, setCopied] = useState('');
  const latest = useRef(0);
  const nameRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLTextAreaElement>(null);

  // Only show lists that belong to the repository currently picked.
  const env = data?.repo === repo ? data.env : null;

  const load = useCallback(async () => {
    if (!repo) return;
    const id = ++latest.current;
    setLoading(true);
    setLoadError('');
    try {
      const next = await api.repoEnv(repo);
      if (id === latest.current) setData({ repo, env: next });
    } catch (e) {
      if (id === latest.current) setLoadError(message(e));
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [repo]);

  useEffect(() => { void load(); }, [load]);

  const openEditor = (next: Editor) => { setSheetError(''); setReveal(false); setEditor(next); };
  const openRemoval = (next: Removal) => { setSheetError(''); setRemoval(next); };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor || busy) return;
    setBusy(true);
    setSheetError('');
    try {
      await api.saveRepoEnv(editor.kind, { repo, name: editor.name, value: editor.value, create: editor.create });
      showToast(`${editor.name} ${editor.create ? 'added' : 'saved'}.`);
      setEditor(null);
      void load();
    } catch (err) {
      setSheetError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!removal || busy) return;
    setBusy(true);
    setSheetError('');
    try {
      await api.deleteRepoEnv(removal.kind, repo, removal.name);
      showToast(`${removal.name} deleted.`);
      setRemoval(null);
      void load();
    } catch (err) {
      setSheetError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (name: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(name);
      setTimeout(() => setCopied((c) => (c === name ? '' : c)), 1500);
    } catch {
      showToast('Could not copy. Open the variable and copy its value there.');
    }
  };

  const noun = editor?.kind === 'secret' ? 'secret' : 'variable';

  return (
    <div className="max-w-3xl mx-auto p-4 sm:p-7 space-y-6">
      <div>
        <h1 className="text-xl font-bold text-white">Environment</h1>
        <p className="text-sm text-slate-500 mt-1">GitHub Actions variables and secrets for one repository. A build receives only the names its workflow refers to.</p>
      </div>

      <div className="flex gap-2">
        <Select title="Repository" ariaLabel="Repository" value={repo} onChange={setPicked} disabled={!pushable.length}
          placeholder={reposLoading ? 'Loading repositories…' : 'No repository with write access'}
          options={pushable.map((r) => ({ value: r, label: r }))} className="h-11 flex-1 min-w-0 font-mono text-sm" />
        <button type="button" onClick={() => void load()} disabled={!repo || loading} aria-label="Reload variables and secrets" className="h-11 w-11 shrink-0 rounded-lg border border-white/10 text-slate-400 flex items-center justify-center disabled:opacity-40">
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {loadError && (
        <div role="alert" className="p-4 rounded-xl border border-rose-400/25 bg-rose-400/[.06] text-sm text-rose-200 space-y-2">
          <p>{loadError}</p>
          <button type="button" onClick={() => void load()} className="font-bold underline">Try again</button>
        </div>
      )}
      {!env && loading && <p role="status" className="text-sm text-slate-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Loading variables and secrets…</p>}

      <Section title="Repository variables" note="Plain text. Visible to anyone who can manage this repository." count={env?.variables.length}
        addLabel="Add variable" disabled={!env} onAdd={() => openEditor({ kind: 'variable', name: '', value: '', create: true })}
        empty="No variables yet. Add one for settings such as an API base URL.">
        {env?.variables.map((v) => (
          <div key={v.name} className="p-3 pl-4 flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <div className="text-sm text-white font-mono break-all">{v.name}</div>
              <div className="text-xs text-slate-400 font-mono truncate mt-1">{v.value}</div>
              <div className="text-[11px] text-slate-600 mt-1">{updated(v.updatedAt)}</div>
            </div>
            <button type="button" className={iconButton} aria-label={`Copy value of ${v.name}`} onClick={() => void copy(v.name, v.value)}>{copied === v.name ? <Check className="w-4 h-4 text-emerald-300" /> : <Copy className="w-4 h-4" />}</button>
            <button type="button" className={iconButton} aria-label={`Edit ${v.name}`} onClick={() => openEditor({ kind: 'variable', name: v.name, value: v.value, create: false })}><Pencil className="w-4 h-4" /></button>
            <button type="button" className={`${iconButton} hover:!text-rose-400`} aria-label={`Delete ${v.name}`} onClick={() => openRemoval({ kind: 'variable', name: v.name })}><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
      </Section>

      <Section title="Repository secrets" note="Encrypted. A saved value can be replaced but never read back." count={env?.secrets.length}
        addLabel="Add secret" disabled={!env} onAdd={() => openEditor({ kind: 'secret', name: '', value: '', create: true })}
        empty="No secrets yet. Add one for API keys and tokens.">
        {env?.secrets.map((s) => (
          <div key={s.name} className="p-3 pl-4 flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <div className="text-sm text-white font-mono break-all">{s.name}</div>
              <div className="text-[11px] text-slate-600 mt-1">{s.managed ? 'Managed on the Keystore page' : updated(s.updatedAt)}</div>
            </div>
            {!s.managed && <>
              <button type="button" className={iconButton} aria-label={`Replace value of ${s.name}`} onClick={() => openEditor({ kind: 'secret', name: s.name, value: '', create: false })}><Pencil className="w-4 h-4" /></button>
              <button type="button" className={`${iconButton} hover:!text-rose-400`} aria-label={`Delete ${s.name}`} onClick={() => openRemoval({ kind: 'secret', name: s.name })}><Trash2 className="w-4 h-4" /></button>
            </>}
          </div>
        ))}
      </Section>

      <Sheet open={!!editor} title={editor?.create ? `Add ${noun}` : editor?.kind === 'secret' ? 'Replace secret value' : 'Edit variable'}
        onClose={() => setEditor(null)} initialFocusRef={editor?.create ? nameRef : valueRef}>
        {editor && (
          <form onSubmit={save} className="min-h-0 overflow-y-auto px-4 pb-4 pt-1 space-y-3">
            <label className="block space-y-1.5">
              <span className="text-xs text-slate-400">Name</span>
              <input ref={nameRef} required readOnly={!editor.create} value={editor.name} maxLength={255}
                onChange={(e) => setEditor({ ...editor, name: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })}
                placeholder={editor.kind === 'secret' ? 'API_KEY' : 'API_BASE_URL'} autoComplete="off" autoCapitalize="characters" spellCheck={false}
                className={`${field} h-11 read-only:opacity-60`} />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs text-slate-400">{editor.create ? 'Value' : 'New value'}</span>
              <textarea ref={valueRef} required rows={4} value={editor.value} onChange={(e) => setEditor({ ...editor, value: e.target.value })}
                autoComplete="off" autoCapitalize="off" spellCheck={false}
                style={editor.kind === 'secret' && !reveal ? ({ WebkitTextSecurity: 'disc' } as React.CSSProperties) : undefined}
                className={`${field} py-2 resize-y`} />
            </label>
            {editor.kind === 'secret' && (
              <button type="button" onClick={() => setReveal((r) => !r)} className="text-xs text-slate-400 flex items-center gap-1.5 hover:text-white">
                {reveal ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}{reveal ? 'Hide value' : 'Show value'}
              </button>
            )}
            {sheetError && <p role="alert" className="text-sm text-rose-300">{sheetError}</p>}
            <button type="submit" disabled={busy} className="w-full h-11 rounded-lg bg-emerald-400 text-black font-bold disabled:opacity-50">
              {busy ? 'Saving…' : editor.create ? `Add ${noun}` : 'Save value'}
            </button>
          </form>
        )}
      </Sheet>

      <Sheet open={!!removal} title={`Delete ${removal?.kind || ''}`} onClose={() => setRemoval(null)}>
        {removal && (
          <div className="min-h-0 overflow-y-auto px-4 pb-4 pt-1 space-y-3">
            <p className="text-sm text-slate-300">Delete <span className="font-mono text-white break-all">{removal.name}</span> from <span className="font-mono text-white break-all">{repo}</span>? Workflows that use it will get an empty value. This cannot be undone.</p>
            {sheetError && <p role="alert" className="text-sm text-rose-300">{sheetError}</p>}
            <button type="button" onClick={() => void remove()} disabled={busy} className="w-full h-11 rounded-lg bg-rose-500 text-white font-bold disabled:opacity-50">
              {busy ? 'Deleting…' : `Delete ${removal.kind}`}
            </button>
          </div>
        )}
      </Sheet>
    </div>
  );
};
