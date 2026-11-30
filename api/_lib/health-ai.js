// Prompts and allergy/diet filters for Health AI (photo, chef, workout).
export function filterByDietAndAllergies(ideas = [], profile = {}) {
  const allergies = (profile.allergies || []).map((a) => a.toLowerCase());
  const diet = (profile.diet || '').toLowerCase();
  return ideas.filter((item) => {
    const text = JSON.stringify(item).toLowerCase();
    if (allergies.some((a) => text.includes(a))) return false;
    if (diet === 'veg' && /(chicken|fish|mutton|pork|beef|egg)/.test(text)) return false;
    if (diet === 'vegan' && /(chicken|fish|egg|milk|paneer|dahi|curd|ghee|cheese)/.test(text)) return false;
    return true;
  });
}

export function buildPhotoPrompt() {
  return 'Identify the food items in this meal photo with estimated grams, kcal, protein, carbs, and fat as JSON.';
}

export function buildChefPrompt(have, profile) {
  return `Suggest 3 Indian dishes using: ${have}. Diet: ${profile?.diet || 'any'}. Never use: ${(profile?.allergies || []).join(', ') || 'none'}.`;
}
