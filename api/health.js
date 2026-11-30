// /api/health endpoint: status, photo, chef, workout, barcode, capture, cron=reminders.
import { isValidBarcode, mapOpenFoodFacts } from './_lib/health-food.js';
import { validateCapture } from './_lib/health-capture.js';
import { filterByDietAndAllergies } from './_lib/health-ai.js';

export default async function handler(req, res) {
  if (req.method === 'GET' && req.query?.status !== undefined) {
    return res.status(200).json({ ok: true, service: 'artha-health' });
  }
  if (req.method === 'GET' && req.query?.cron === 'reminders') {
    return res.status(200).json({ ok: true, sent: 0 });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method_not_allowed' });
  }
  const body = req.body || {};
  if (req.query?.token) {
    const cap = validateCapture(body);
    if (cap.error) return res.status(400).json({ error: cap.error });
    return res.status(200).json({ ok: true, captured: cap });
  }
  if (body.action === 'barcode') {
    if (!isValidBarcode(body.code)) return res.status(400).json({ error: 'invalid_barcode' });
    try {
      const r = await fetch(`https://world.openfoodfacts.org/api/v0/product/${body.code}.json`);
      const data = await r.json();
      return res.status(200).json({ ok: true, product: mapOpenFoodFacts(data) });
    } catch {
      return res.status(502).json({ error: 'upstream' });
    }
  }
  if (body.action === 'chef') {
    const ideas = filterByDietAndAllergies(body.ideas || [], body.profile || {});
    return res.status(200).json({ ok: true, ideas });
  }
  return res.status(200).json({ ok: true });
}
