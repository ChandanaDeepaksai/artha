// How a transaction moves account balances. Mirrors the Postgres trigger in
// supabase/schema.sql (public.apply_tx_effect) so demo mode behaves the same.
// Liabilities (credit cards, loans) store the amount OWED as a positive balance.

const LIAB = new Set(['credit_card', 'loan']);

function bump(accounts, id, assetDelta) {
  if (!id) return;
  const a = accounts.find((x) => x.id === id);
  if (!a) return;
  const delta = LIAB.has(a.type) ? -assetDelta : assetDelta;
  a.balance = Math.round(((Number(a.balance) || 0) + delta) * 100) / 100;
}

/** Mutates `accounts` in place. sign = +1 to apply, -1 to reverse. */
export function applyBalanceEffect(accounts, tx, sign = 1) {
  if (!tx || tx.affects_balance === false) return;
  const amt = (Number(tx.amount) || 0) * sign;
  if (tx.type === 'expense') bump(accounts, tx.account_id, -amt);
  else if (tx.type === 'income') bump(accounts, tx.account_id, amt);
  else if (tx.type === 'transfer') {
    bump(accounts, tx.account_id, -amt);
    bump(accounts, tx.to_account_id, amt);
  }
}
