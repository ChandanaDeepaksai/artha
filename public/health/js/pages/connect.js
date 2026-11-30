// Connections page: Health Connect, Samsung Health CSV import, Apple Shortcut, reminders, data export.
import { html, useState } from '../kit.js';
import { useStore } from '../store.js';
import { parseSamsungHealthCsv } from '../core/importers.js';

export function Connect() {
  const s = useStore();
  const [csvMsg, setCsvMsg] = useState('');

  function onFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const rows = parseSamsungHealthCsv(String(reader.result || ''), 'steps');
      setCsvMsg(`Parsed ${rows.length} rows from ${file.name}`);
    };
    reader.readAsText(file);
  }

  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Connections</h1>
      <div class="h-card">
        <div class="h-card-title"><span>Health Connect (Android)</span></div>
        <p class="muted" style="font-size:13.5px">Open Artha Health inside the Artha Android app (1.3.0+) to sync Samsung Health, Google Fit, and Fitbit via Health Connect.</p>
      </div>
      <div class="h-card">
        <div class="h-card-title"><span>Import Samsung Health CSV</span></div>
        <input type="file" accept=".csv" onChange=${onFile} />
        ${csvMsg && html`<p style="margin-top:8px;color:#16a34a">${csvMsg}</p>`}
      </div>
      <div class="h-card">
        <div class="h-card-title"><span>Your data</span></div>
        <button class="nu-btn" onClick=${() => {
          const blob = new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'artha-health-export.json';
          a.click();
        }}>Download JSON export</button>
      </div>
    </div>
  `;
}
