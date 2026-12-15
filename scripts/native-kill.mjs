// Usage: node scripts/native-kill.mjs off|on|status
// "off" stops new native builds at once. "on" only clears the kill flag; WB_NATIVE_BUILDS_ENABLED=1
// and the allowlist still apply. Needs the same storage credentials as the API in the environment.
import { kv } from '../lib/kv.js';
import { NATIVE_KILL_KEY } from '../lib/native-gate.js';

const cmd = process.argv[2];
if (!['off', 'on', 'status'].includes(cmd)) {
  console.error('Usage: node scripts/native-kill.mjs off|on|status');
  process.exit(1);
}
if (cmd === 'off') await kv.set(NATIVE_KILL_KEY, '1');
if (cmd === 'on') await kv.del(NATIVE_KILL_KEY);
console.log((await kv.get(NATIVE_KILL_KEY)) ? 'Native builds: KILLED' : 'Native builds: kill flag clear');
process.exit(0);
