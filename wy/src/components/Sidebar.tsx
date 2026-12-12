import React from 'react';
import { useApp } from '../context/AppContext';
import { Home, Terminal, Wrench, KeyRound, HardDrive, Server, X, Smartphone, LogOut, Rocket, Bug, FolderKanban, HelpCircle, Wallet } from 'lucide-react';

interface SidebarProps { open: boolean; onClose: () => void; }

export const Sidebar: React.FC<SidebarProps> = ({ open, onClose }) => {
  const { currentTab, setCurrentTab, subscription, lifetimeFree, rateLimits, user, logout } = useApp();
  const [legalOpen, setLegalOpen] = React.useState(false);
  const go = (id: string, tool?: string) => {
    setCurrentTab(id as any);
    if (tool) setTimeout(() => window.dispatchEvent(new CustomEvent('wybuild:tool-open', { detail: { tool } })), 0);
    if (window.matchMedia('(max-width: 1023px)').matches) onClose();
  };
  const items = [
    ['dashboard', 'Build', Home],
    ['projects', 'Projects', FolderKanban],
    ['twa', 'Web → Android', Smartphone],
    ['builds', 'Logs', Terminal],
    ['releases', 'Releases', Rocket],
    ['errors', 'Errors', Bug],
    ['tools', 'Free tools', Wrench],
    ['devstudio', 'Dev Studio', HardDrive],
    ['settings', 'Keystore', KeyRound],
    ['plans', 'Billing', Wallet],
    ['howitworks', 'How it works', HelpCircle],
  ] as const;
  return <>
    <div onClick={onClose} className={`fixed inset-0 z-40 bg-black/65 lg:hidden ${open ? '' : 'hidden'}`} />
    <aside className={`wybuild-sidebar fixed inset-y-0 left-0 z-50 w-64 bg-[#050707] border-r border-emerald-950/70 flex flex-col transition-transform lg:static ${open ? 'translate-x-0' : '-translate-x-full lg:translate-x-0 lg:-ml-64'}`}>
      <div className="wybuild-sidebar-header h-16 px-4 flex items-center justify-between border-b border-emerald-950/70 shrink-0">
        <div className="flex items-center gap-2.5"><div className="w-8 h-8 rounded-lg bg-emerald-400/10 border border-emerald-400/20 flex items-center justify-center"><Server className="w-4 h-4 text-emerald-300"/></div><div><div className="font-bold text-white">WyBuild</div><div className="text-[10px] text-slate-500">build Android, simply</div></div></div>
        <button onClick={onClose} className="lg:hidden p-2 text-slate-400"><X className="w-5 h-5"/></button>
      </div>
      <nav className="wybuild-sidebar-nav flex-1 min-h-0 p-3 space-y-1 overflow-y-auto overscroll-contain">
        {items.map(([id,label,Icon]) => <button key={id} onClick={() => go(id, id === 'settings' ? 'keystore' : undefined)} className={`w-full min-h-11 px-3 rounded-lg flex items-center gap-3 text-sm ${currentTab===id ? 'bg-emerald-400/10 text-emerald-200 border border-emerald-400/15' : 'text-slate-400 hover:bg-white/[.03] hover:text-white'}`}><Icon className="w-4 h-4"/><span>{label}</span></button>)}
      </nav>
      <div className="m-3 p-3 shrink-0 rounded-lg bg-white/[.02] border border-white/[.05] text-[11px] text-slate-500">
        <div className="flex justify-between"><span>{'Builds'}</span><span className="text-slate-300 font-mono">{lifetimeFree || subscription.plan === 'pro' ? 'Unlimited' : `${Math.max(0, rateLimits.freeBuildLimit - rateLimits.freeBuildsUsed)} free left`}</span></div>
      </div>
      <div className="wybuild-sidebar-footer mx-3 mb-2 border-t border-white/[.05] pt-2 shrink-0">
        <button onClick={() => setLegalOpen(v => !v)} className="w-full px-1 py-2 flex items-center justify-between text-[11px] font-semibold text-slate-500 hover:text-slate-300">
          <span>Legal</span><span>{legalOpen ? '−' : '+'}</span>
        </button>
        {legalOpen && <div className="grid gap-1 pb-2">
          <a href="/privacy.html" className="px-2 py-1.5 rounded text-[11px] text-slate-500 hover:text-slate-200">Privacy Policy</a>
          <a href="/terms.html" className="px-2 py-1.5 rounded text-[11px] text-slate-500 hover:text-slate-200">Terms of Service</a>
          <a href="/acceptable-use.html" className="px-2 py-1.5 rounded text-[11px] text-slate-500 hover:text-slate-200">Acceptable Use</a>
          <a href="/refunds.html" className="px-2 py-1.5 rounded text-[11px] text-slate-500 hover:text-slate-200">Billing & Refunds</a>
        </div>}
      </div>
      {user && <div className="mx-3 mb-3 pt-3 border-t border-white/[.05] shrink-0">
        <div className="px-1 pb-2 text-[11px] text-slate-500 truncate">Signed in as <span className="text-slate-300 font-mono">{user.login}</span></div>
        <button onClick={() => { void logout(); }} className="w-full min-h-11 px-3 rounded-lg flex items-center gap-3 text-sm text-slate-400 hover:bg-red-400/10 hover:text-red-300"><LogOut className="w-4 h-4"/><span>Sign out</span></button>
      </div>}
    </aside>
  </>;
};
