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
];

export default { name: 'repo-integrity', tests };
