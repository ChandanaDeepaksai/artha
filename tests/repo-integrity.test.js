// Repository integrity: files the app loads at runtime must exist in the repo. (A merge once dropped
// public/vendor/qrcode.js; the phone-capture QR code and Split's UPI QR codes silently broke.)
// Node only — skipped in the browser runner, which has no file system.
import { ok } from './assert.js';

async function nodeFs() {
  try {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const url = await import('node:url');
    return { fs, path, root: path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..') };
  } catch {
    return null;
  }
}

function walk(fs, path, dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(fs, path, p, out);
    else if (/\.(js|mjs|html)$/.test(name)) out.push(p);
  }
  return out;
}

const tests = [
  { name: 'every vendor library the app loads exists in public/vendor', async fn() {
    const env = await nodeFs();
    if (!env) return; // browser runner
    const { fs, path, root } = env;
    const pub = path.join(root, 'public');
    const missing = [];
    for (const file of walk(fs, path, pub)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/['"`(](?:\.\.?\/)+vendor\/([A-Za-z0-9._-]+\.(?:m?js))['"`)]/g)) {
        if (!fs.existsSync(path.join(pub, 'vendor', m[1]))) missing.push(`${path.relative(root, file)} → vendor/${m[1]}`);
      }
    }
    ok(!missing.length, `missing vendor files: ${missing.join(', ')}`);
  } },
  { name: 'every SQL migration referenced by the worker and docs exists', async fn() {
    const env = await nodeFs();
    if (!env) return;
    const { fs, path, root } = env;
    const files = [...walk(fs, path, path.join(root, 'worker')), path.join(root, 'README.md'), ...fs.readdirSync(path.join(root, 'docs')).map((f) => path.join(root, 'docs', f))];
    const missing = [];
    for (const file of files) {
      if (!fs.existsSync(file)) continue;
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/supabase\/migrations\/([0-9a-z_]+\.sql)/g)) {
        if (!fs.existsSync(path.join(root, 'supabase', 'migrations', m[1]))) missing.push(`${path.relative(root, file)} → ${m[1]}`);
      }
    }
    ok(!missing.length, `missing migrations: ${[...new Set(missing)].join(', ')}`);
  } },
  { name: 'the database accepts every command the worker understands', async fn() {
    const env = await nodeFs();
    if (!env) return;
    const { fs, path, root } = env;
    const bot = fs.readFileSync(path.join(root, 'worker', 'bot.js'), 'utf8');
    const body = bot.slice(bot.indexOf('async function handleCommand('), bot.indexOf("default: throw new Error(`Unknown command"));
    const known = [...body.matchAll(/^ {6}case '([a-z_]+)'/gm)].map((m) => m[1]);
    ok(known.length > 15, `found the worker's commands: ${known.length}`);
    // Migrations run oldest first, so the last file that sets the list decides.
    const dir = path.join(root, 'supabase', 'migrations');
    const lists = fs.readdirSync(dir).sort().map((f) => /add constraint trade_commands_allowed_type_check check \(\s*type in \(([^)]*)\)/.exec(fs.readFileSync(path.join(dir, f), 'utf8'))).filter(Boolean);
    const allowed = new Set([...lists[lists.length - 1][1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
    const refused = known.filter((c) => !allowed.has(c));
    ok(!refused.length, `the database would refuse: ${refused.join(', ')}`);
  } },
];

export default { name: 'repo-integrity', tests };
