// Login return page (/connect/) for brokers (Stocks) and official app connections (Deals). Apps redirect here,
// with a one-time code in the query string. We move it into the app's hash route and hand over:
//   Zerodha  ?request_token=…&status=success&state=zerodha.xxxx   (state via redirect_params)
//   Upstox   ?code=…&state=upstox.xxxx
//   Fyers    ?auth_code=…&state=fyers.xxxx (or ?code=…)
//   Angel One ?auth_token=…&feed_token=…&state=angelone.xxxx
(function () {
  var q = new URLSearchParams(location.search);
  var state = q.get('state') || '';
  // Deals: Swiggy / Zomato official logins come back with state "deal-<app>.<random>".
  var deal = /^deal-([a-z]+)\./.exec(state);
  if (deal) {
    var dn = new URLSearchParams();
    dn.set('connect', deal[1]);
    dn.set('state', state);
    var derr = q.get('error_description') || q.get('error') || '';
    if (q.get('code') && !derr) dn.set('code', q.get('code'));
    if (derr) dn.set('error', String(derr).slice(0, 120));
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
    var dt = '../#/deals?' + dn.toString();
    var db = document.getElementById('back');
    if (db) db.href = dt;
    location.replace(dt);
    return;
  }
  var broker = (state.split('.')[0] || q.get('broker') || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  // Some brokers don't echo `state`; recognise them by the parameters they send back.
  if (!broker) {
    if (q.get('request_token')) broker = 'zerodha';
    else if (q.get('auth_token') && q.get('feed_token')) broker = 'angelone';
    else if (q.get('auth_code') || q.get('s')) broker = 'fyers';
    else if (q.get('code')) broker = 'upstox';
  }
  var code = q.get('request_token') || q.get('code') || q.get('auth_code') || q.get('auth_token') || '';
  var status = (q.get('status') || q.get('s') || '').toLowerCase();
  var error = q.get('error_description') || q.get('error') || q.get('message') || (status && status !== 'success' && status !== 'ok' ? status : '');
  var next = new URLSearchParams();
  next.set('connect', broker || 'unknown');
  if (state) next.set('state', state);
  if (code && !error) next.set('code', code);
  if (error) next.set('error', String(error).slice(0, 120));
  // Drop the code from history before leaving this page.
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
  var target = '../#/stocks?' + next.toString();
  var back = document.getElementById('back');
  if (back) back.href = target;
  location.replace(target);
})();
