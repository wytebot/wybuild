import React from 'react';
import { useApp } from '../../context/AppContext';

const PLANS = [
  { id: 'daily', name: 'Daily', price: '$0.50', period: 'per day' },
  { id: 'monthly', name: 'Monthly', price: '$5', period: 'per month' },
  { id: 'yearly', name: 'Yearly', price: '$50', period: 'per year', note: 'Save $10 vs 12 months' },
];

export const PlansView: React.FC = () => {
  const { subscription, lifetimeFree } = useApp();
  const active = subscription?.plan === 'pro';
  const buy = (pack: string) => window.dispatchEvent(new CustomEvent('wybuild:checkout-open', { detail: { pack } }));
  return <div className="p-4 sm:p-6 lg:p-8 max-w-4xl mx-auto space-y-5">
    <header>
      <h1 className="text-2xl sm:text-3xl font-bold text-white">Billing</h1>
      <p className="mt-2 text-sm text-slate-400">Free accounts get 10 successful builds, once. Pro gives unlimited builds and 5 at a time instead of 3. One-time payment, no automatic renewal.</p>
    </header>
    {lifetimeFree ? <p className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">Your account is Free Forever. No payment needed.</p> : <>
      {active && <p className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">Pro is active until {new Date(subscription.proUntil || (subscription.status === 'active' ? subscription.nextBillingDate : subscription.graceUntil || '')).toLocaleString()}. Buying again adds time.</p>}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {PLANS.map(p => <article key={p.id} className="rounded-2xl border border-slate-800 bg-slate-950 p-5 flex flex-col">
          <h2 className="font-bold text-white">{p.name}</h2>
          <div className="mt-3 text-3xl font-bold text-white">{p.price}</div>
          <div className="text-xs text-slate-400">{p.period}</div>
          <p className="mt-2 flex-1 text-xs text-emerald-300">{p.note}</p>
          <button onClick={() => buy(p.id)} className="mt-4 w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 py-3 text-sm font-bold text-slate-950">Pay {p.price}</button>
        </article>)}
      </div>
    </>}
  </div>;
};
