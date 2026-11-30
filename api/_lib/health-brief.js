// Telegram morning briefing & due dose formatter.
export function buildBriefingText({ profile, meds = [], dueDoses = [] }) {
  const lines = [`Good morning${profile?.name ? `, ${profile.name}` : ''}!`];
  if (dueDoses.length) lines.push(`Medicines due: ${dueDoses.map((d) => `${d.name} (${d.time})`).join(', ')}`);
  const low = meds.filter((m) => m.stock !== undefined && m.stock <= 5);
  if (low.length) lines.push(`Refill soon: ${low.map((m) => m.name).join(', ')}`);
  return lines.join('\n');
}
