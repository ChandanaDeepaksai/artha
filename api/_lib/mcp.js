// Official MCP client wrappers for Swiggy, Zomato, and Instamart.
// Live calls require SWIGGY_MCP_ENABLED=true / ZOMATO_MCP_ENABLED=true and user OAuth tokens.
import { parseSwiggyMenu, parseZomatoMenu } from './deal-normalize.js';

export async function swiggySearch(query, { token, enabled = process.env.SWIGGY_MCP_ENABLED === 'true', fetchImpl = fetch } = {}) {
  if (!enabled || !token) return { enabled: false, items: [] };
  const r = await fetchImpl('https://mcp.swiggy.com/food/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query }),
  });
  if (!r.ok) return { enabled: true, items: [], error: `Swiggy ${r.status}` };
  const data = await r.json();
  return { enabled: true, items: parseSwiggyMenu(data) };
}

export async function zomatoSearch(query, { token, enabled = process.env.ZOMATO_MCP_ENABLED === 'true', fetchImpl = fetch } = {}) {
  if (!enabled || !token) return { enabled: false, items: [] };
  const r = await fetchImpl('https://mcp.zomato.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query }),
  });
  if (!r.ok) return { enabled: true, items: [], error: `Zomato ${r.status}` };
  const data = await r.json();
  return { enabled: true, items: parseZomatoMenu(data) };
}

export async function swiggyUsuals({ token, enabled = process.env.SWIGGY_MCP_ENABLED === 'true', fetchImpl = fetch } = {}) {
  if (!enabled || !token) return { enabled: false, usuals: [] };
  const r = await fetchImpl('https://mcp.swiggy.com/food/orders', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) return { enabled: true, usuals: [], error: `Swiggy ${r.status}` };
  const data = await r.json();
  const orders = Array.isArray(data.orders) ? data.orders : [];
  return {
    enabled: true,
    usuals: orders.slice(0, 10).map((o) => ({
      id: o.orderId || o.id,
      app: 'swiggy',
      category: 'food',
      title: o.itemName || o.restaurantName || 'Swiggy Order',
      price: Number(o.total || o.amount || 0),
    })),
  };
}

export async function instamartBasket(items = [], { token, enabled = process.env.SWIGGY_MCP_ENABLED === 'true', fetchImpl = fetch } = {}) {
  if (!enabled || !token) return { enabled: false, prices: {} };
  const r = await fetchImpl('https://mcp.swiggy.com/instamart/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ items }),
  });
  if (!r.ok) return { enabled: true, prices: {}, error: `Instamart ${r.status}` };
  const data = await r.json();
  return { enabled: true, prices: data.prices || {} };
}
