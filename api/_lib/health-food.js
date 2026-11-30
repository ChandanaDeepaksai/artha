// Barcode validation (GS1 / UPC-E) and Open Food Facts mapping.
export function isValidBarcode(code) {
  const s = String(code || '').replace(/\D/g, '');
  return s.length === 8 || s.length === 12 || s.length === 13;
}

export function mapOpenFoodFacts(json) {
  const p = json && json.product;
  if (!p) return null;
  const n = p.nutriments || {};
  return {
    name: p.product_name || 'Unknown product',
    kcal: Math.round(n['energy-kcal_100g'] || 0),
    protein: +(n.proteins_100g || 0).toFixed(1),
    carbs: +(n.carbohydrates_100g || 0).toFixed(1),
    fat: +(n.fat_100g || 0).toFixed(1),
  };
}
