// Module hooks: in-memory storage, plus empty stand-ins for packages the native route never calls.
const data = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const KV = `
const m = globalThis.__wbStore;
export const kv = {
  async get(k) { if (globalThis.__wbKvDown === k) throw new Error('down'); return m.get(k) ?? null; },
  async set(k, v) { m.set(k, v); return 'OK'; },
  async del(k) { m.delete(k); return 1; },
  async incr(k) { m.set(k, (m.get(k) || 0) + 1); return m.get(k); },
  async decr(k) { m.set(k, (m.get(k) || 0) - 1); return m.get(k); },
  async expire() { return 1; },
  async sadd() { return 1; }, async srem() { return 1; }, async smembers() { return []; },
};`;
const STUBS = {
  tweetnacl: 'export default {};', blakejs: 'export default {};', jszip: 'export default { loadAsync: async () => ({ file: () => globalThis.__wbZip }) };',
  'firebase-admin/app': 'export const initializeApp = () => {}, cert = () => {}, getApps = () => [];',
  'firebase-admin/messaging': 'export const getMessaging = () => {};',
};
export async function resolve(spec, ctx, next) {
  if (spec.endsWith('/lib/kv.js')) return data(KV);
  if (spec in STUBS) return data(STUBS[spec]);
  return next(spec, ctx);
}
