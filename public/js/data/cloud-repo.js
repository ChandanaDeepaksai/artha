// Supabase-backed repository (Auth + Postgres with Row Level Security + Realtime).
import { randomToken, uuid } from '../lib/util.js';
import { seedCategoriesAndRules } from '../core/defaults.js';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.supabase && window.supabase.createClient) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load Supabase client'));
    document.head.appendChild(s);
  });
}

const TABLE_ORDER = {
  accounts: ['sort', true],
  categories: ['sort', true],
  rules: ['priority', false],
  goals: ['created_at', true],
  bills: ['next_due', true],
  snapshots: ['date', true],
};

export async function createCloudRepo(config) {
  await loadScript('./vendor/supabase.js');
  const sb = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  let uid = null;

  const check = ({ data, error }) => {
    if (error) throw new Error(error.message || 'Database error');
    return data;
  };

  async function fetchAll(table, orderCol, asc) {
    const out = [];
    const page = 1000;
    for (let from = 0; ; from += page) {
      let q = sb.from(table).select('*');
      if (orderCol) q = q.order(orderCol, { ascending: asc });
      if (table === 'transactions') q = q.order('date', { ascending: false }).order('created_at', { ascending: false });
      const data = check(await q.range(from, from + page - 1));
      out.push(...data);
      if (data.length < page) break;
    }
    return out;
  }

  const repo = {
    mode: 'cloud',
    sb,
    async session() {
      const { data } = await sb.auth.getSession();
      uid = data.session ? data.session.user.id : null;
      return data.session;
    },
    onAuth(cb) {
      const { data } = sb.auth.onAuthStateChange((event, session) => {
        uid = session ? session.user.id : null;
        cb(event, session);
      });
      return () => data.subscription.unsubscribe();
    },
    async signIn(email, password) {
      check(await sb.auth.signInWithPassword({ email, password }));
    },
    async signUp(email, password, name) {
      const data = check(await sb.auth.signUp({
        email, password,
        options: { data: { name }, emailRedirectTo: location.origin + location.pathname },
      }));
      return { needsConfirmation: !data.session };
    },
    async magicLink(email) {
      check(await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } }));
    },
    async resetPassword(email) {
      check(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }));
    },
    async updatePassword(password) {
      check(await sb.auth.updateUser({ password }));
    },
    async signOut() {
      await sb.auth.signOut();
    },

    async loadAll(user) {
      uid = user.id;
      let profile = check(await sb.from('profiles').select('*').eq('id', uid).maybeSingle());
      if (!profile) {
        profile = check(await sb.from('profiles').insert({
          id: uid,
          name: (user.user_metadata && user.user_metadata.name) || (user.email || '').split('@')[0],
          ingest_token: randomToken(),
        }).select().single());
      }
      let categories = await fetchAll('categories', 'sort', true);
      let rules = await fetchAll('rules', 'priority', false);
      let accounts = await fetchAll('accounts', 'sort', true);
      if (!profile.seeded || categories.length === 0) {
        if (categories.length === 0) {
          const seed = seedCategoriesAndRules(uuid);
          categories = check(await sb.from('categories').insert(seed.categories.map((c) => ({ ...c, user_id: uid }))).select());
          rules = check(await sb.from('rules').insert(seed.rules.map((r) => ({ ...r, user_id: uid }))).select());
        }
        if (accounts.length === 0) {
          accounts = check(await sb.from('accounts').insert({ id: uuid(), user_id: uid, name: 'Cash in wallet', type: 'cash', balance: 0, sort: 0 }).select());
        }
        profile = check(await sb.from('profiles').update({ seeded: true }).eq('id', uid).select().single());
      }
      const [transactions, goals, bills, snapshots] = await Promise.all([
        fetchAll('transactions'),
        fetchAll('goals', ...TABLE_ORDER.goals),
        fetchAll('bills', ...TABLE_ORDER.bills),
        fetchAll('snapshots', ...TABLE_ORDER.snapshots),
      ]);
      return { profile, accounts, categories, rules, transactions, goals, bills, snapshots };
    },

    async insert(table, rows, { ignoreDuplicateRefs = false } = {}) {
      const list = (Array.isArray(rows) ? rows : [rows]).map((r) => ({ ...r, user_id: uid }));
      if (!list.length) return [];
      const out = [];
      for (let i = 0; i < list.length; i += 500) {
        const chunk = list.slice(i, i + 500);
        let q;
        if (table === 'transactions' && ignoreDuplicateRefs) {
          q = sb.from(table).upsert(chunk, { onConflict: 'user_id,ref', ignoreDuplicates: true }).select();
        } else {
          q = sb.from(table).insert(chunk).select();
        }
        out.push(...check(await q));
      }
      return out;
    },
    async update(table, id, patch) {
      const clean = { ...patch };
      delete clean.id;
      delete clean.user_id;
      return check(await sb.from(table).update(clean).eq('id', id).select().single());
    },
    async updateMany(table, changes) {
      for (let i = 0; i < changes.length; i += 25) {
        await Promise.all(changes.slice(i, i + 25).map(({ id, ...patch }) => repo.update(table, id, patch)));
      }
    },
    async remove(table, id) {
      check(await sb.from(table).delete().eq('id', id));
    },
    async removeMany(table, ids) {
      for (let i = 0; i < ids.length; i += 200) check(await sb.from(table).delete().in('id', ids.slice(i, i + 200)));
    },
    async upsertSnapshot(snap) {
      check(await sb.from('snapshots').upsert({ ...snap, user_id: uid }, { onConflict: 'user_id,date' }));
    },
    async updateProfile(patch) {
      return check(await sb.from('profiles').update(patch).eq('id', uid).select().single());
    },
    async regenerateToken() {
      const token = randomToken();
      check(await sb.from('profiles').update({ ingest_token: token }).eq('id', uid));
      return token;
    },
    async fetchProfile() {
      return check(await sb.from('profiles').select('*').eq('id', uid).single());
    },
    async fetchAccounts() {
      return fetchAll('accounts', 'sort', true);
    },
    async replaceAll(data) {
      // Import a JSON backup: wipe and re-insert (ids are kept so links survive).
      for (const t of ['transactions', 'bills', 'goals', 'rules', 'snapshots', 'categories', 'accounts']) {
        check(await sb.from(t).delete().eq('user_id', uid));
      }
      const strip = (rows) => (rows || []).map(({ user_id, created_at, updated_at, ...r }) => ({ ...r, user_id: uid }));
      for (const t of ['accounts', 'categories', 'rules', 'goals', 'bills', 'snapshots']) {
        const rows = strip(data[t]);
        for (let i = 0; i < rows.length; i += 500) check(await sb.from(t).insert(rows.slice(i, i + 500)));
      }
      const txs = strip(data.transactions).map((t) => ({ ...t, affects_balance: false }));
      for (let i = 0; i < txs.length; i += 500) check(await sb.from('transactions').insert(txs.slice(i, i + 500)));
      if (data.profile) {
        const { id, ingest_token, email_token, email_status, ...p } = data.profile;
        await repo.updateProfile(p);
      }
    },
    subscribe(onChange) {
      if (!uid) return () => {};
      const ch = sb.channel(`artha-${uid}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions', filter: `user_id=eq.${uid}` }, (p) => onChange('transactions', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'accounts', filter: `user_id=eq.${uid}` }, (p) => onChange('accounts', p))
        .subscribe();
      return () => sb.removeChannel(ch);
    },
  };
  return repo;
}
