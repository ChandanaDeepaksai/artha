// Artha Home & Vehicle — real tank-to-tank km/L mileage, auto-detected petrol-pump spends from Money,
// utility bill spike alerts (electricity/broadband/gas) and appliance servicing.
import { html, useState, useMemo } from '../../js/lib/ui.js';
import { Card, Icon, Button, Badge, Field, Modal, Empty } from '../../js/components/common.js';
import { money, pct } from '../../js/lib/format.js';
import { todayStr, addDays, diffDays } from '../../js/lib/dates.js';
import { uuid } from '../../js/lib/util.js';
import { useL, updateData, openModal, closeModal } from '../store.js';
import { mountLifeApp, Kpi } from '../shell.js';
import { vehicleStats, detectFuelTransactions, utilityTrends } from '../core/home.js';

function seedHome(bridge, { empty } = {}) {
  const t0 = todayStr();
  if (empty) return { vehicle: { name: 'My Car', reg: '', nextServiceKm: 0, pucDue: '' }, fuelLogs: [], utilities: [], appliances: [] };
  return {
    vehicle: { name: 'Honda City ZX', reg: 'KA-01-MQ-4821', nextServiceKm: 45000, pucDue: addDays(t0, 11) },
    fuelLogs: [
      { id: 'fl1', date: addDays(t0, -45), station: 'Shell Indiranagar', odometer: 42120, litres: 32.5, amount: 3440 },
      { id: 'fl2', date: addDays(t0, -28), station: 'HPCL ORR', odometer: 42610, litres: 31.0, amount: 3255 },
      { id: 'fl3', date: addDays(t0, -14), station: 'IndianOil Koramangala', odometer: 43125, litres: 33.2, amount: 3486 },
      { id: 'fl4', date: addDays(t0, -3), station: 'Shell Indiranagar', odometer: 43610, litres: 30.8, amount: 3265 },
    ],
    utilities: [
      { kind: 'electricity', month: '2026-08', amount: 2420 }, { kind: 'electricity', month: '2026-09', amount: 2580 },
      { kind: 'electricity', month: '2026-10', amount: 2650 }, { kind: 'electricity', month: '2026-11', amount: 3490 },
      { kind: 'broadband', month: '2026-09', amount: 1179 }, { kind: 'broadband', month: '2026-10', amount: 1179 }, { kind: 'broadband', month: '2026-11', amount: 1179 },
      { kind: 'gas', month: '2026-09', amount: 903 }, { kind: 'gas', month: '2026-11', amount: 903 },
    ],
    appliances: [
      { id: 'ap1', name: 'Bedroom Split AC (Daikin)', lastService: addDays(t0, -160), nextDue: addDays(t0, 20), note: 'Jet wash & gas pressure check' },
      { id: 'ap2', name: 'Kent RO Water Purifier', lastService: addDays(t0, -195), nextDue: addDays(t0, -15), note: 'Sediment + carbon filter change' },
    ],
  };
}

function AddFuelModal({ preset = {} }) {
  const s = useL();
  const lastOdo = (s.data.fuelLogs || []).reduce((m, x) => Math.max(m, Number(x.odometer) || 0), 0);
  const [f, setF] = useState({ date: preset.date || todayStr(), station: preset.station || 'Shell / HPCL', odometer: lastOdo ? String(lastOdo + 450) : '', litres: preset.estLitres ? String(preset.estLitres) : '', amount: preset.amount ? String(preset.amount) : '' });
  const [err, setErr] = useState('');
  const set = (p) => setF((x) => ({ ...x, ...p }));
  async function save(e) {
    e.preventDefault();
    if (!(Number(f.odometer) > 0 && Number(f.litres) > 0 && Number(f.amount) > 0)) { setErr('Enter odometer km, litres and ₹ amount'); return; }
    await updateData((d) => {
      d.fuelLogs = [...(d.fuelLogs || []), { id: uuid(), txId: preset.txId || null, date: f.date, station: f.station.trim(), odometer: Number(f.odometer), litres: Number(f.litres), amount: Number(f.amount) }];
      return d;
    }, 'Fuel fill logged');
    closeModal();
  }
  return html`<${Modal} title="Log a fuel fill" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="local_gas_station" onClick=${save}>Save fill<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <div class="form-grid">
        <${Field} label="Date"><input class="input" type="date" value=${f.date} onInput=${(e) => set({ date: e.currentTarget.value })} /><//>
        <${Field} label="Station"><input class="input" value=${f.station} onInput=${(e) => set({ station: e.currentTarget.value })} /><//>
        <${Field} label="Odometer (km)" error=${err}><input class="input" type="number" value=${f.odometer} onInput=${(e) => { set({ odometer: e.currentTarget.value }); setErr(''); }} /><//>
        <${Field} label="Litres"><input class="input" type="number" step="0.1" value=${f.litres} onInput=${(e) => set({ litres: e.currentTarget.value })} /><//>
        <${Field} label="Amount (₹)"><input class="input" type="number" value=${f.amount} onInput=${(e) => set({ amount: e.currentTarget.value })} /><//>
      </div>
    </form>
  <//>`;
}

function AddApplianceModal() {
  const t0 = todayStr();
  const [f, setF] = useState({ name: '', note: '', lastService: t0, nextDue: addDays(t0, 180) });
  const [err, setErr] = useState('');
  const set = (p) => setF((x) => ({ ...x, ...p }));
  async function save(e) {
    e.preventDefault();
    if (!f.name.trim()) { setErr('Enter the appliance name'); return; }
    await updateData((d) => {
      d.appliances = [{ id: uuid(), name: f.name.trim(), note: f.note.trim(), lastService: f.lastService || t0, nextDue: f.nextDue || addDays(t0, 180) }, ...(d.appliances || [])];
      return d;
    }, `Added "${f.name.trim()}"`);
    closeModal();
  }
  return html`<${Modal} title="Add appliance service" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="build" onClick=${save}>Save<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <${Field} label="Appliance" error=${err}><input class="input" placeholder="e.g. Living room Split AC, Kent RO" value=${f.name} onInput=${(e) => { set({ name: e.currentTarget.value }); setErr(''); }} /><//>
      <${Field} label="Service note"><input class="input" placeholder="e.g. Jet wash & filter check" value=${f.note} onInput=${(e) => set({ note: e.currentTarget.value })} /><//>
      <div class="form-grid">
        <${Field} label="Last serviced"><input class="input" type="date" value=${f.lastService} onInput=${(e) => set({ lastService: e.currentTarget.value })} /><//>
        <${Field} label="Next due"><input class="input" type="date" value=${f.nextDue} onInput=${(e) => set({ nextDue: e.currentTarget.value })} /><//>
      </div>
    </form>
  <//>`;
}

function VehiclePage() {
  const s = useL();
  const [customFuel, setCustomFuel] = useState('');
  const v = s.data.vehicle || {};
  const st = useMemo(() => vehicleStats(s.data.fuelLogs), [s.data.fuelLogs]);
  const fuelSpots = useMemo(() => detectFuelTransactions(s.bridge.money.transactions, s.data.fuelLogs, s.data.customFuelMerchants), [s.bridge.money.transactions, s.data.fuelLogs, s.data.customFuelMerchants]);
  const lastOdo = (s.data.fuelLogs || []).reduce((m, x) => Math.max(m, Number(x.odometer) || 0), 0);
  const kmToService = v.nextServiceKm > 0 && lastOdo > 0 ? v.nextServiceKm - lastOdo : null;

  async function teachFuel(e) {
    e.preventDefault();
    const kw = customFuel.trim();
    if (!kw) return;
    await updateData((d) => {
      d.customFuelMerchants = [...new Set([...(d.customFuelMerchants || []), kw])];
      return d;
    }, `Home will now auto-spot “${kw}” as a petrol station`);
    setCustomFuel('');
  }

  return html`<div class="stack">
    <div class="l-kpis">
      <${Kpi} label="Average mileage" value=${st.avgKmPerL ? `${st.avgKmPerL} km/L` : '—'} sub=${st.lastKmPerL ? `Last fill: ${st.lastKmPerL} km/L` : 'Log 2 fills to compute'} icon="speed" tone="pos" />
      <${Kpi} label="Running cost" value=${st.costPerKm ? `₹${st.costPerKm}/km` : '—'} sub=${`${st.totalKm.toLocaleString('en-IN')} km tracked`} icon="local_gas_station" />
      <${Kpi} label="Total fuel spend" value=${money(st.totalCost)} sub=${`${st.totalLitres} L logged`} icon="payments" />
      <${Kpi} label="Next service" value=${kmToService != null ? `${kmToService.toLocaleString('en-IN')} km` : '—'} sub=${`${v.name || 'Vehicle'}${v.reg ? ` · ${v.reg}` : ''}`} icon="build" tone=${kmToService != null && kmToService < 1000 ? 'warn' : ''} />
    </div>

    <${Card} title="Fuel payments spotted in Artha Money" sub="Import from petrol-pump SMS with one tap — or teach Home your local bunk’s name">
      ${fuelSpots.length > 0 && html`<div class="list mb-12">${fuelSpots.map((sp) => html`<div class="list-row" key=${sp.txId}>
        <${Icon} name="local_gas_station" />
        <div class="grow"><b>${sp.station}</b><div class="xs muted">${sp.date} · ~${sp.estLitres} L est.</div></div>
        <div class="l-row-end">
          <b class="num">${money(sp.amount)}</b>
          <${Button} size="sm" variant="secondary" icon="add" onClick=${() => openModal('add-fuel', { preset: sp })}>Log fill<//>
        </div>
      </div>`)}</div>`}
      <form class="row gap-8 wrap" onSubmit=${teachFuel}>
        <input class="input grow" placeholder="Local petrol station not showing up? Type its name (e.g. Sri Sai Fuels)…" value=${customFuel} onInput=${(e) => setCustomFuel(e.currentTarget.value)} />
        <${Button} type="submit" size="sm" variant="secondary" icon="auto_awesome">Track station<//>
      </form>
    <//>

    <${Card} title="Fuel & mileage log" sub="Tank-to-tank efficiency for every fill"
      action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('add-fuel')}>Log fill<//>`}>
      ${(s.data.fuelLogs || []).length ? html`<div class="l-tbl-wrap"><table class="l-tbl">
        <thead><tr><th class="hide-sm">Date</th><th>Station</th><th class="r hide-sm">Odometer</th><th class="r hide-sm">Litres</th><th class="r">Amount</th></tr></thead>
        <tbody>${[...(s.data.fuelLogs || [])].reverse().map((l) => html`<tr key=${l.id}>
          <td class="xs muted hide-sm">${l.date}</td>
          <td><b>${l.station}</b><div class="xs muted show-sm">${l.date} · ${Number(l.odometer).toLocaleString('en-IN')} km · ${l.litres} L</div></td>
          <td class="r hide-sm">${Number(l.odometer).toLocaleString('en-IN')} km</td><td class="r hide-sm">${l.litres} L</td><td class="r"><b>${money(l.amount)}</b></td>
        </tr>`)}</tbody>
      </table></div>` : html`<${Empty} icon="local_gas_station" title="No fuel fills logged yet">Log two fills with odometer readings to calculate your real km/L.<//>`}
    <//>
  </div>`;
}

function UtilitiesPage() {
  const s = useL();
  const [kw, setKw] = useState('');
  const [kind, setKind] = useState('electricity');
  const trends = useMemo(() => utilityTrends(s.data.utilities, s.bridge.money.transactions, s.data.customUtilities), [s.data.utilities, s.bridge.money.transactions, s.data.customUtilities]);
  const t0 = todayStr();
  const markServiced = (id) => updateData((d) => {
    d.appliances = (d.appliances || []).map((a) => (a.id === id ? { ...a, lastService: t0, nextDue: addDays(t0, 180) } : a));
    return d;
  }, 'Service date updated (+6 months)');
  async function teachUtility(e) {
    e.preventDefault();
    const k = kw.trim();
    if (!k) return;
    await updateData((d) => {
      d.customUtilities = { ...(d.customUtilities || {}), [k]: kind };
      return d;
    }, `Tracking “${k}” under ${kind} bills`);
    setKw('');
  }

  return html`<div class="stack">
    <${Card} title="Utility bill trends & spike alerts" sub="Electricity, broadband, gas and society bills — flags jumps ≥ 25% above your 3-month average">
      ${trends.length ? html`<div class="grid mb-12">${trends.map((tr) => html`<div class="card flat span-4" key=${tr.kind}>
        <div class="row between"><b style="text-transform:capitalize">${tr.kind}</b>
          <${Badge} tone=${tr.spike ? 'warn' : 'pos'}>${tr.spike ? `+${pct(tr.deltaPct, 0)} spike` : 'Normal'}<//>
        </div>
        <div class="mt-8" style="font-family:var(--font-num);font-size:24px;font-weight:660">${money(tr.latestAmount)}</div>
        <div class="xs muted mt-4">${tr.latestMonth} · 3-mo avg ${money(tr.avgPrev)}</div>
      </div>`)}</div>` : html`<p class="small muted mb-12">No utility bills detected yet — once electricity, broadband or gas bills appear in Artha Money (or you add a provider below), 3-month averages and spike alerts show up here.</p>`}
      <form class="row gap-8 wrap" onSubmit=${teachUtility}>
        <input class="input grow" placeholder="Local utility or ISP not detected? Add merchant name (e.g. YouBroadband, CESC)…" value=${kw} onInput=${(e) => setKw(e.currentTarget.value)} />
        <select class="select" style="width:auto" value=${kind} onChange=${(e) => setKind(e.currentTarget.value)}>
          <option value="electricity">Electricity</option><option value="broadband">Broadband</option><option value="gas">Gas</option><option value="society">Society</option>
        </select>
        <${Button} type="submit" size="sm" variant="secondary" icon="auto_awesome">Track provider<//>
      </form>
    <//>

    <${Card} title="Appliance maintenance schedule" sub="AC servicing, RO filters, geyser & chimney"
      action=${html`<${Button} size="sm" variant="secondary" icon="add" onClick=${() => openModal('add-appliance')}>Add appliance<//>`}>
      ${(s.data.appliances || []).length ? html`<div class="list">${(s.data.appliances || []).map((a) => {
        const left = a.nextDue ? diffDays(t0, a.nextDue) : null;
        const status = left == null ? ['Scheduled', ''] : left < 0 ? ['Overdue', 'neg'] : left <= 30 ? ['Due soon', 'warn'] : ['Scheduled', 'pos'];
        return html`<div class="list-row" key=${a.id}>
          <${Icon} name="build" />
          <div class="grow"><b>${a.name}</b><div class="xs muted">${[a.note, a.lastService ? `last ${a.lastService}` : '', a.nextDue ? `due ${a.nextDue}` : ''].filter(Boolean).join(' · ')}</div></div>
          <div class="l-row-end">
            <${Badge} tone=${status[1]}>${status[0]}<//>
            <${Button} size="sm" variant="secondary" icon="check" onClick=${() => markServiced(a.id)}>Done<//>
          </div>
        </div>`;
      })}</div>` : html`<${Empty} icon="build" title="No appliances tracked yet" action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('add-appliance')}>Add appliance<//>`}>Track AC jet-wash, RO filter changes or geyser service reminders.<//>`}
    <//>
  </div>`;
}

mountLifeApp({
  id: 'home',
  name: 'Home',
  seed: seedHome,
  primaryAction: { label: 'Log fuel', icon: 'local_gas_station', run: () => openModal('add-fuel') },
  routes: [
    { path: '/', label: 'Vehicle & fuel', short: 'Vehicle', icon: 'directions_car', title: 'Vehicle mileage & fuel', sub: 'Real km/L efficiency, ₹/km cost and petrol-pump spends from Artha Money', page: VehiclePage },
    { path: '/utilities', label: 'Utilities & service', short: 'Utilities', icon: 'bolt', title: 'Bills & appliance care', sub: 'Spot utility spikes and track AC / RO servicing', page: UtilitiesPage },
  ],
  modals: { 'add-fuel': AddFuelModal, 'add-appliance': AddApplianceModal },
  ai: {
    prompts: ['What is my car’s real mileage?', 'Any utility bill spikes?', 'What appliance service is due?'],
    intro: 'Ask about your vehicle mileage, utility bill spikes, or appliance service schedules.',
    context: (s) => ({ today: todayStr(), vehicle: s.data.vehicle, stats: vehicleStats(s.data.fuelLogs), utilities: utilityTrends(s.data.utilities, s.bridge.money.transactions, s.data.customUtilities), appliances: s.data.appliances || [] }),
    suggestions: (s) => {
      const sp = utilityTrends(s.data.utilities, s.bridge.money.transactions, s.data.customUtilities).find((u) => u.spike);
      return sp ? [{ title: `${sp.kind} bill jumped ${pct(sp.deltaPct, 0)}`, body: `${money(sp.latestAmount)} vs avg ${money(sp.avgPrev)}`, prompt: 'Any utility bill spikes?' }] : [];
    },
    answer: (q, ctx) => {
      if (/appliance|service|ac|ro|due/i.test(q)) {
        const list = ctx.appliances || [];
        return list.length ? list.map((a) => `- **${a.name}:** due ${a.nextDue} (${a.note})`).join('\n') : 'No appliance service dates saved yet.';
      }
      if (/bill|utilit|electric|spike/i.test(q)) {
        const sp = (ctx.utilities || []).filter((u) => u.spike);
        return sp.length ? sp.map((u) => `- **${u.kind}** jumped to **${money(u.latestAmount)}** (3-mo avg ${money(u.avgPrev)}).`).join('\n') : 'All utility bills look steady compared to your 3-month average.';
      }
      const st = ctx.stats || {};
      return `Your **${(ctx.vehicle || {}).name || 'vehicle'}** averages **${st.avgKmPerL || '—'} km/L** at **₹${st.costPerKm || '—'}/km** across ${st.totalKm || 0} km logged.`;
    },
  },
});
