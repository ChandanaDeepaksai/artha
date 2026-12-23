// Interview preparation from your own résumé: what they can ask about each claim, your gaps, and what to ask them.
import { html, useMemo } from '../../../js/lib/ui.js';
import { Card } from '../kit.js';
import { prepFor } from '../core/interview.js';

export function Prep({ view }) {
  const p = useMemo(() => (view.resume ? prepFor({ job: view.job, resume: view.resume, match: view.match }) : null), [view]);
  if (!p) return null;
  const group = (title, items, open) => items.length > 0 && html`<details class="j-prep" open=${open}><summary><b>${title}</b><span class="xs muted">${items.length}</span></summary>${items.map((x, i) => html`<div class="j-q" key=${i}><b>${x.q}</b><div class="small muted">${x.hint}</div></div>`)}</details>`;
  return html`<${Card} title="Interview prep" sub="Questions this résumé and this post are likely to raise" id="prep">
    ${group('About what you claim', p.claims, true)}${group('About your skills', p.skills)}${group('About the gaps', p.gaps)}${group('For this kind of role', p.role)}
    <details class="j-prep"><summary><b>Good questions to ask them</b><span class="xs muted">${p.ask.length}</span></summary><ul class="j-ul">${p.ask.map((x) => html`<li key=${x}>${x}</li>`)}</ul></details>
  <//>`;
}
