// Local (browser-only) repository used for demo mode. Mirrors the cloud
// repository's API and emulates the database triggers (balance updates).
import { generateDemo } from '../core/demo-data.js';
import { uuid, randomToken } from '../lib/util.js';
import { todayStr } from '../lib/dates.js';
import { applyBalanceEffect } from './balance.js';

const KEY = 'artha.demo.v3';
const TABLES = ['accounts', 'categories', 'rules', 'transactions', 'goals', 'bills', 'snapshots'];
export const DEMO_USER = { id: 'demo', email: 'demo@artha.local' };

export function createLocalRepo() {
  let db = null;
  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { console.warn('Could not save demo data', e); }
  };
  const load = () => {
    try { db = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { db = null; }
    if (db) for (const t of TABLES) db[t] = db[t] || [];
    return db;
  };
  const clone = (x) => JSON.parse(JSON.stringify(x));

  return {
    mode: 'demo',
    hasData() { return !!load(); },
    async start() {
      if (!load()) {
        db = generateDemo(todayStr());
        persist();
      }
      return DEMO_USER;
    },
    async reset() {
      db = generateDemo(todayStr());
      persist();
    },
    async wipe() {
      localStorage.removeItem(KEY);
      db = null;
    },
    async loadAll() {
      if (!db) load();
      return clone(db);
    },
    async insert(table, rows, { ignoreDuplicateRefs = false } = {}) {
      const list = (Array.isArray(rows) ? rows : [rows]).map((r) => ({ id: r.id || uuid(), created_at: new Date().toISOString(), ...r }));
      const inserted = [];
      for (const r of list) {
        if (table === 'transactions' && r.ref && db.transactions.some((t) => t.ref === r.ref)) {
          if (ignoreDuplicateRefs) continue;
          throw new Error('Duplicate transaction');
        }
        db[table].push(r);
        if (table === 'transactions') applyBalanceEffect(db.accounts, r, 1);
        inserted.push(r);
      }
      persist();
      return clone(inserted);
    },
    async update(table, id, patch) {
      const i = db[table].findIndex((r) => r.id === id);
      if (i < 0) throw new Error('Not found');
      const before = db[table][i];
      const after = { ...before, ...patch, updated_at: new Date().toISOString() };
      if (table === 'transactions') {
        applyBalanceEffect(db.accounts, before, -1);
        applyBalanceEffect(db.accounts, after, 1);
      }
      db[table][i] = after;
      persist();
      return clone(after);
    },
    async updateMany(table, changes) {
      for (const { id, ...patch } of changes) await this.update(table, id, patch);
    },
    async remove(table, id) {
      const row = db[table].find((r) => r.id === id);
      if (!row) return;
      if (table === 'transactions') applyBalanceEffect(db.accounts, row, -1);
      db[table] = db[table].filter((r) => r.id !== id);
      // Emulate foreign-key behaviour
      if (table === 'categories') {
        db.transactions.forEach((t) => { if (t.category_id === id) t.category_id = null; });
        db.rules = db.rules.filter((r) => r.category_id !== id);
        db.bills.forEach((b) => { if (b.category_id === id) b.category_id = null; });
      }
      if (table === 'accounts') {
        db.transactions.forEach((t) => {
          if (t.account_id === id) t.account_id = null;
          if (t.to_account_id === id) t.to_account_id = null;
        });
        db.goals.forEach((g) => { if (g.account_id === id) g.account_id = null; });
        db.bills.forEach((b) => { if (b.account_id === id) b.account_id = null; });
      }
      persist();
    },
    async removeMany(table, ids) {
      for (const id of ids) await this.remove(table, id);
    },
    async upsertSnapshot(snap) {
      const i = db.snapshots.findIndex((s) => s.date === snap.date);
      if (i >= 0) db.snapshots[i] = { ...db.snapshots[i], ...snap };
      else db.snapshots.push({ id: uuid(), ...snap });
      persist();
    },
    async updateProfile(patch) {
      db.profile = { ...db.profile, ...patch };
      persist();
      return clone(db.profile);
    },
    async regenerateToken() {
      db.profile.ingest_token = randomToken();
      persist();
      return db.profile.ingest_token;
    },
    async fetchAccounts() {
      return clone(db.accounts);
    },
    async replaceAll(data) {
      db = { profile: { ...db.profile, ...(data.profile || {}), id: 'demo' } };
      for (const t of TABLES) db[t] = data[t] || [];
      persist();
    },
    subscribe() { return () => {}; },
  };
}
