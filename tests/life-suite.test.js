// Unit tests for all 6 Artha Life Suite pure engines (Split, Tax, Vault, Focus, Travel, Home)
// plus /api/chat registration and unknown-input classification across Artha. Pure JS — no network.
import { eq, ok, near } from './assert.js';
import { computeShares, shareGap, netBalances, simplifyDebts, rawPairwiseDebts, upiPayLink, findSettlementMatches, unmatchedIncomingCredits, suggestPayer, personalShareSummary, debtAging } from '../public/life/core/split.js';
import { hraExemption, vdaTax, capitalGainsTax, compareRegimes, harvestingIdeas, advanceTaxSchedule, detectFromTransactions, deductionHeadroom } from '../public/life/core/tax.js';
import { daysUntil, classifyVault, spotWarrantyCandidates, spotOtherBigPurchases, coverageCheck, emergencyBinder } from '../public/life/core/vault.js';
import { evaluateAutoHabits, habitStreak, crossAppCorrelations, focusScore } from '../public/life/core/focus.js';
import { optimiseTravelCards, tripSpendSummary, convertFx } from '../public/life/core/travel.js';
import { vehicleStats, detectFuelTransactions, utilityTrends } from '../public/life/core/home.js';
import { suggestTransaction, extractLast4 } from '../public/js/core/categorize.js';
import { DEFAULT_CATEGORIES } from '../public/js/core/defaults.js';
import { inferMuscleGroup } from '../public/health/js/core/exercises.js';
import { workoutVolume } from '../public/health/js/core/workouts.js';
import { estimateFoodMacros } from '../public/health/js/core/foods.js';
import { APPS, systemPromptFor, parseClassifyReply, createChatHandler } from '../api/chat.js';

const tests = [
  // ------------------------------------------------------------------ Split
  {
    name: 'split: equal split distributes paise rounding fairly so sum matches bill exactly',
    fn() {
      const sh = computeShares(100, 'equal', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
      eq(sh.length, 3);
      eq(sh[0].share, 33.34);
      eq(sh[1].share, 33.33);
      eq(sh[2].share, 33.33);
      near(sh.reduce((s, x) => s + x.share, 0), 100, 0.001);
    },
  },
  {
    name: 'split: exact, percent and shares modes compute expected shares',
    fn() {
      const ex = computeShares(1000, 'exact', [{ id: 'a', value: 700 }, { id: 'b', value: 300 }]);
      eq(ex[0].share, 700);
      eq(ex[1].share, 300);

      const pc = computeShares(1500, 'percent', [{ id: 'a', value: 60 }, { id: 'b', value: 40 }]);
      eq(pc[0].share, 900);
      eq(pc[1].share, 600);

      const wt = computeShares(1200, 'shares', [{ id: 'a', value: 2 }, { id: 'b', value: 1 }]);
      eq(wt[0].share, 800);
      eq(wt[1].share, 400);
    },
  },
  {
    name: 'split: netBalances & simplifyDebts collapse circular group debts into minimum transfers',
    fn() {
      const people = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
      const expenses = [
        { id: 'e1', amount: 3000, paidBy: 'a', groupId: 'g1', shares: computeShares(3000, 'equal', people) }, // a:+2000 b:-1000 c:-1000
        { id: 'e2', amount: 1500, paidBy: 'b', groupId: 'g1', shares: computeShares(1500, 'equal', people) }, // a:+1500 b:0 c:-1500
      ];
      const bal = netBalances(expenses, []);
      eq(bal.a, 1500);
      eq(bal.b, 0);
      eq(bal.c, -1500);
      const plan = simplifyDebts(bal);
      eq(plan.length, 1);
      eq(plan[0].from, 'c');
      eq(plan[0].to, 'a');
      eq(plan[0].amount, 1500);

      // After settlement, all balances zero out
      const settled = netBalances(expenses, [{ from: 'c', to: 'a', amount: 1500 }]);
      eq(simplifyDebts(settled).length, 0);
    },
  },
  {
    name: 'split: upiPayLink produces valid NPCI deep link and rejects malformed VPAs',
    fn() {
      eq(upiPayLink({ upiId: 'not-a-vpa', amount: 500 }), '');
      const link = upiPayLink({ upiId: 'aarav@okhdfcbank', name: 'Aarav', amount: 1250.5, note: 'Goa villa' });
      ok(link.startsWith('upi://pay?'));
      ok(link.includes('pa=aarav%40okhdfcbank'));
      ok(link.includes('am=1250.50'));
      ok(link.includes('cu=INR'));
    },
  },
  {
    name: 'split: findSettlementMatches matches incoming UPI credits by name + amount and ignores used txIds',
    fn() {
      const people = [{ id: 'me', name: 'Aarav' }, { id: 'rahul', name: 'Rahul Sharma' }];
      const bal = { me: 2400, rahul: -2400 };
      const txs = [
        { id: 'tx1', type: 'income', amount: 2400, merchant: 'UPI/CR/Rahul Sharma', note: 'Goa split' },
        { id: 'tx2', type: 'expense', amount: 2400, merchant: 'Rahul Sharma' },
        { id: 'tx3', type: 'transfer', amount: 2400, merchant: 'Amazon Pay ICICI bill' },
      ];
      const m = findSettlementMatches(txs, bal, people, 'me', []);
      eq(m.length, 1);
      eq(m[0].from, 'rahul');
      eq(m[0].confidence, 'high');
      eq(findSettlementMatches(txs, bal, people, 'me', [{ txId: 'tx1' }]).length, 0);
    },
  },
  {
    name: 'split: personalShareSummary separates total paid vs true personal share vs reimbursable',
    fn() {
      const people = [{ id: 'me' }, { id: 'f1' }, { id: 'f2' }, { id: 'f3' }];
      const expenses = [
        { amount: 4000, paidBy: 'me', shares: computeShares(4000, 'equal', people) }, // paid 4000, share 1000, reimbursable 3000
        { amount: 800, paidBy: 'f1', shares: computeShares(800, 'equal', [people[0], people[1]]) }, // paid 0, share 400
      ];
      const s = personalShareSummary(expenses, 'me');
      eq(s.paidByMe, 4000);
      eq(s.myShare, 1400);
      eq(s.reimbursable, 3000);
      eq(s.othersPaidForMe, 400);
    },
  },

  // ------------------------------------------------------------------ Tax
  {
    name: 'tax: New Regime Section 87A gives zero slab tax up to ₹12.75L salary (₹12L taxable) + marginal relief above',
    fn() {
      const r1275 = compareRegimes({ salary: 1275000 });
      eq(r1275.newRegime.taxableNormal, 1200000);
      eq(r1275.newRegime.slabTax, 0);
      eq(r1275.newRegime.totalTax, 0);

      // ₹12,85,000 salary → ₹12,10,000 taxable → raw slab tax is ₹61,500, marginal relief caps slab tax at ₹10,000!
      const r1285 = compareRegimes({ salary: 1285000 });
      eq(r1285.newRegime.taxableNormal, 1210000);
      eq(r1285.newRegime.slabTax, 10000);
      eq(r1285.newRegime.cess, 400);
      eq(r1285.newRegime.totalTax, 10400);
    },
  },
  {
    name: 'tax: Old Regime wins when HRA + 80C + 80D + NPS + home loan interest are high',
    fn() {
      const res = compareRegimes({
        salary: 2200000, basic: 880000, hraReceived: 440000, rentPaid: 480000, metro: true,
        sec80c: 150000, sec80ccd1b: 50000, sec80d: 75000, homeLoanInterest: 200000,
      });
      eq(hraExemption({ basic: 880000, hraReceived: 440000, rentPaid: 480000, metro: true }), 392000);
      eq(res.recommended, 'old');
      eq(res.savings, 35204);
    },
  },
  {
    name: 'tax: VDA (Sec 115BBH) taxes profitable trades at 30% without offsetting losses + estimates 1% TDS',
    fn() {
      const plans = [
        { status: 'closed', realized_pnl: 1000, size_contracts: 1, entry_fill: 50000 }, // +₹88,000 gain
        { status: 'closed', realized_pnl: -600, size_contracts: 1, entry_fill: 50000 }, // -₹52,800 disallowed loss
        { status: 'open', realized_pnl: 500, size_contracts: 1, entry_fill: 50000 }, // ignored (open)
      ];
      const v = vdaTax(plans, 88);
      eq(v.taxableGains, 88000);
      eq(v.disallowedLosses, 52800);
      eq(v.taxBeforeCess, 26400); // 30% of 88,000 — NOT 30% of net 35,200!
      eq(v.winningTrades, 1);
      eq(v.losingTrades, 1);
      ok(v.tdsEstimate > 0);
    },
  },
  {
    name: 'tax: Equity STCG 20% and LTCG 12.5% above ₹1.25L exemption',
    fn() {
      const cg = capitalGainsTax({ stcg: 50000, ltcg: 225000 });
      eq(cg.ltcgExemption, 125000);
      eq(cg.ltcgTaxable, 100000);
      eq(cg.stcgTax, 10000);
      eq(cg.ltcgTax, 12500);
      eq(cg.totalBeforeCess, 22500);
    },
  },
  {
    name: 'tax: harvestingIdeas spots unrealized losers & remaining ₹1.25L LTCG room',
    fn() {
      const h = harvestingIdeas([
        { symbol: 'PAYTM', qty: 20, avg: 1000, ltp: 700 }, // -6000
        { symbol: 'INFY', qty: 10, avg: 1400, ltp: 1800 }, // +4000
      ], 10000, 40000);
      eq(h.losers.length, 1);
      eq(h.losers[0].unrealizedLoss, 6000);
      eq(h.ltcgRoom, 85000);
      eq(h.potentialTaxSaved, 1200);
    },
  },
  {
    name: 'tax: advanceTaxSchedule splits payable ≥ ₹10,000 into 15/30/30/25% instalments',
    fn() {
      const exempt = advanceTaxSchedule(8000, '2026-11-30');
      eq(exempt.required, false);
      const req = advanceTaxSchedule(100000, '2026-11-30');
      eq(req.required, true);
      eq(req.fyLabel, 'FY 2026–27');
      eq(req.instalments.map((i) => i.due).join(','), '15000,30000,30000,25000');
      eq(req.instalments[2].status, 'soon'); // 15 Dec is 15 days from 30 Nov
    },
  },
  {
    name: 'tax: detectFromTransactions reads Money salary, rent and 80C/80D notes',
    fn() {
      const d = detectFromTransactions([
        { date: '2026-10-31', type: 'income', amount: 150000, merchant: 'Acme Salary Payroll' },
        { date: '2026-11-30', type: 'income', amount: 150000, merchant: 'Acme Salary Payroll' },
        { date: '2026-11-01', type: 'expense', amount: 30000, merchant: 'NoBroker', note: 'Flat rent' },
        { date: '2026-11-10', type: 'expense', amount: 18000, merchant: 'HDFC Ergo', note: 'Health insurance' },
      ]);
      eq(d.monthsSeen, 2);
      eq(d.salaryAnnual, 1800000);
      eq(d.rentAnnual, 180000);
      eq(d.sec80d, 100000); // 18k × 6 annualised capped at statutory ₹1,00,000 limit
    },
  },

  // ------------------------------------------------------------------ Vault
  {
    name: 'vault: daysUntil & classifyVault sort by urgency and sum annual premiums',
    fn() {
      eq(daysUntil('2026-12-10', '2026-11-30'), 10);
      eq(daysUntil('2026-11-25', '2026-11-30'), -5);
      const c = classifyVault([
        { id: '1', category: 'insurance', title: 'Health', premium: 18000, expiryDate: '2026-12-20' },
        { id: '2', category: 'vehicle', title: 'PUC', expiryDate: '2026-11-20' },
        { id: '3', category: 'warranty', title: 'MacBook', expiryDate: '2027-01-15' },
      ], '2026-11-30');
      eq(c.overdue.length, 1);
      eq(c.urgent.length, 1);
      eq(c.soon.length, 1);
      eq(c.annualPremiums, 18000);
      eq(c.items[0].id, '2');
    },
  },
  {
    name: 'vault: spotWarrantyCandidates detects electronics ≥ ₹5,000 using t.note and skips tracked items',
    fn() {
      const txs = [
        { id: 't1', type: 'expense', amount: 89900, merchant: 'Apple Store', date: '2026-08-12', note: 'iPhone 17' },
        { id: 't2', type: 'expense', amount: 1200, merchant: 'Amazon', date: '2026-10-01', note: 'Cable' },
        { id: 't3', type: 'expense', amount: 42000, merchant: 'Croma', date: '2026-09-01', note: 'LG AC' },
      ];
      const found = spotWarrantyCandidates(txs, [{ txId: 't3', title: 'Croma — LG AC' }]);
      eq(found.length, 1);
      eq(found[0].txId, 't1');
      eq(found[0].suggestedExpiry, '2027-08-12');
    },
  },
  {
    name: 'vault: coverageCheck & emergencyBinder unite Vault, Money and Health Medical ID',
    fn() {
      const items = [
        { category: 'insurance', subType: 'Term Life', title: 'ICICI Term', coverAmount: 10000000, nominee: 'Meera' },
        { category: 'insurance', subType: 'Health', title: 'HDFC Ergo', coverAmount: 500000, nominee: '' },
      ];
      const cov = coverageCheck({ items, annualIncome: 1500000, totalLoans: 2000000, familySize: 2 });
      eq(cov.recommendedTerm, 20000000);
      eq(cov.termGap, 10000000);
      eq(cov.recommendedHealth, 1500000);
      eq(cov.healthGap, 1000000);
      eq(cov.missingNominees.length, 1);

      const ice = emergencyBinder({
        vaultItems: items,
        money: { accounts: [{ name: 'HDFC Savings', type: 'bank', balance: 250000 }] },
        health: { profile: { name: 'Aarav', medicalId: { bloodGroup: 'B+', emergencyName: 'Meera', emergencyPhone: '+91 90000' } }, meds: [{ name: 'Thyroxine', dose: '50 mcg', active: true }] },
      });
      eq(ice.bloodGroup, 'B+');
      eq(ice.activeMeds.length, 1);
      eq(ice.accounts.length, 1);
      eq(ice.policies.length, 2);
    },
  },

  // ------------------------------------------------------------------ Focus
  {
    name: 'focus: evaluateAutoHabits ticks steps, protein (from body.kg), workout, meds and zero delivery live',
    fn() {
      const habits = evaluateAutoHabits('2026-11-30', {
        health: {
          profile: { stepsGoal: 8000 },
          daily: [{ date: '2026-11-30', steps: 9200 }],
          body: [{ date: '2026-11-29', kg: 80 }],
          foods: [{ date: '2026-11-30', protein: 72 }],
          workouts: [{ date: '2026-11-30' }],
          meds: [{ id: 'm1', active: true }],
          medLogs: [{ date: '2026-11-30', status: 'taken' }],
        },
        money: {
          transactions: [{ date: '2026-11-30', type: 'expense', amount: 420, merchant: 'Swiggy', note: 'Lunch' }],
        },
      });
      const byKey = Object.fromEntries(habits.map((h) => [h.key, h]));
      eq(byKey.auto_steps.done, true);
      eq(byKey.auto_protein.done, true); // 72g >= round(80 * 0.83 = 66)
      eq(byKey.auto_gym.done, true);
      eq(byKey.auto_meds.done, true);
      eq(byKey.auto_nodelivery.done, false);
      eq(byKey.auto_spend.done, true);
    },
  },
  {
    name: 'focus: habitStreak & focusScore compute streaks and bounded 0-100 score',
    fn() {
      const st = habitStreak(['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-29', '2026-11-30'], '2026-11-30');
      eq(st.current, 2);
      eq(st.best, 4);
      eq(st.last7.length, 7);
      eq(focusScore({ habitsDone: 5, habitsTotal: 5, pomoMinutes: 90, tasksDone: 3, tasksTotal: 3 }), 100);
      ok(focusScore({ habitsDone: 2, habitsTotal: 4, pomoMinutes: 25, tasksDone: 1, tasksTotal: 2 }) > 35);
    },
  },
  {
    name: 'focus: crossAppCorrelations surfaces short-sleep food-delivery spike & gym boost',
    fn() {
      const insights = crossAppCorrelations({
        health: {
          daily: [
            { date: '2026-11-20', sleep_min: 340 },
            { date: '2026-11-21', sleep_min: 350 },
            { date: '2026-11-22', sleep_min: 450 },
            { date: '2026-11-23', sleep_min: 460 },
          ],
          workouts: [{ date: '2026-11-22' }, { date: '2026-11-23' }],
        },
        money: {
          transactions: [
            { date: '2026-11-20', type: 'expense', amount: 650, merchant: 'Swiggy' },
            { date: '2026-11-21', type: 'expense', amount: 520, merchant: 'Zomato' },
            { date: '2026-11-22', type: 'expense', amount: 100, merchant: 'Swiggy' },
          ],
        },
      });
      ok(insights.some((i) => i.id === 'sleep-delivery'));
      ok(insights.some((i) => i.id === 'sleep-gym'));
    },
  },

  // ------------------------------------------------------------------ Travel
  {
    name: 'travel: optimiseTravelCards matches Artha credit_card accounts, lounge thresholds & GST forex cost',
    fn() {
      const res = optimiseTravelCards({
        accounts: [
          { id: 'c1', type: 'credit_card', name: 'HDFC Regalia Gold', institution: 'HDFC' },
          { id: 'c2', type: 'credit_card', name: 'ICICI Sapphiro', institution: 'ICICI' },
          { id: 'b1', type: 'bank', name: 'HDFC Savings' },
        ],
        transactions: [
          { type: 'expense', account_id: 'c2', amount: 30000, date: '2026-11-01' },
        ],
        foreignBudgetInr: 100000,
        todayIso: '2026-11-30',
      });
      eq(res.cards.length, 2);
      eq(res.bestForex.accountId, 'c1');
      eq(res.bestForex.forexFeeInr, 2360); // 2% * 1.18 GST
      eq(res.bestLounge.accountId, 'c1');
      const sapphiro = res.cards.find((c) => c.accountId === 'c2');
      eq(sapphiro.loungeUnlocked, false);
      eq(sapphiro.spendShortfall, 45000);
    },
  },
  {
    name: 'travel: tripSpendSummary auto-matches in-window expenses & convertFx converts across currencies',
    fn() {
      const sum = tripSpendSummary(
        { startDate: '2026-11-10', endDate: '2026-11-15', budget: 50000, expenses: [{ category: 'Flights', amountInr: 18000 }] },
        [
          { type: 'expense', date: '2026-11-12', amount: 6500, merchant: 'Goa Resort' },
          { type: 'expense', date: '2026-11-20', amount: 9000, merchant: 'Outside trip' },
        ],
      );
      eq(sum.matchedTx.length, 1);
      eq(sum.spent, 24500);
      eq(sum.remaining, 25500);
      eq(convertFx(100, 'USD', 'INR'), 8800);
      near(convertFx(8800, 'INR', 'USD'), 100, 0.01);
    },
  },

  // ------------------------------------------------------------------ Home
  {
    name: 'home: vehicleStats computes tank-to-tank km/L and ₹/km accurately',
    fn() {
      const st = vehicleStats([
        { date: '2026-10-01', odometer: 20000, litres: 30, amount: 3090 },
        { date: '2026-10-20', odometer: 20450, litres: 30, amount: 3090 }, // 450km / 30L = 15 km/L
        { date: '2026-11-10', odometer: 20930, litres: 30, amount: 3090 }, // 480km / 30L = 16 km/L
      ]);
      eq(st.totalKm, 930);
      eq(st.avgKmPerL, 15.5);
      eq(st.lastKmPerL, 16);
      near(st.costPerKm, 6.65, 0.02);
    },
  },
  {
    name: 'home: detectFuelTransactions & utilityTrends spot petrol stations and ≥25% bill spikes',
    fn() {
      const fuel = detectFuelTransactions([
        { id: 'f1', type: 'expense', amount: 2500, date: '2026-11-22', merchant: 'IndianOil Petrol' },
        { id: 'f2', type: 'expense', amount: 800, date: '2026-11-22', merchant: 'Swiggy' },
      ], []);
      eq(fuel.length, 1);
      eq(fuel[0].txId, 'f1');

      const trends = utilityTrends([
        { kind: 'electricity', month: '2026-08', amount: 2000 },
        { kind: 'electricity', month: '2026-09', amount: 2100 },
        { kind: 'electricity', month: '2026-10', amount: 2050 },
        { kind: 'electricity', month: '2026-11', amount: 2900 }, // +41% spike
      ], []);
      eq(trends.length, 1);
      eq(trends[0].spike, true);
    },
  },

  // ------------------------------------------------------------------ /api/chat registration
  {
    name: 'chat: all 6 Life Suite modules are registered in APPS with dedicated system prompts',
    fn() {
      for (const id of ['split', 'tax', 'vault', 'focus', 'travel', 'home']) {
        ok(APPS.includes(id), `APPS missing ${id}`);
        const prompt = systemPromptFor(id);
        ok(prompt.toLowerCase().includes(id), `prompt for ${id} should mention ${id}`);
      }
      ok(!APPS.includes('career'), 'career should be removed');
    },
  },

  // ------------------------------------------------------------------ Unknown / unrecognised handling across Artha
  {
    name: 'money/categorize: suggestTransaction classifies unfamiliar merchants via history + Indian heuristics + extractLast4',
    fn() {
      const cats = DEFAULT_CATEGORIES.map((c, i) => ({ id: `c-${c.key}`, ...c, archived: false, sort: i }));
      const past = [{ id: 'p1', merchant: 'Udupi Upahar Darshini', amount: 180, type: 'expense', category_id: 'c-eating_out', date: '2026-11-10' }];
      // 1. History similarity match
      const s1 = suggestTransaction({ id: 'u1', merchant: 'Udupi Grand', amount: 180, type: 'expense', date: '2026-11-28' }, cats, past);
      eq(s1.category.key, 'eating_out');
      eq(s1.source, 'history');
      // 2. Business keyword heuristic
      const s2 = suggestTransaction({ id: 'u2', merchant: 'Sri Balaji Medicals', amount: 420, type: 'expense', date: '2026-11-28' }, cats, []);
      eq(s2.category.key, 'health');
      // 3. Person-to-person phone UPI
      const s3 = suggestTransaction({ id: 'u3', merchant: 'Rohan Verma', amount: 950, type: 'expense', method: 'upi', raw: 'to 9876543210@ybl', date: '2026-11-28' }, cats, []);
      eq(s3.category.key, 'people');
      eq(s3.splitHint, true);
      // 4. Own-name self transfer
      const s4 = suggestTransaction({ id: 'u4', merchant: 'Aarav Sharma', amount: 10000, type: 'expense', method: 'upi', date: '2026-11-28' }, cats, [], { userName: 'Aarav Sharma' });
      eq(s4.category.key, 'self');
      eq(s4.type, 'transfer');
      // 5. Refund matching recent expense amount
      const s5 = suggestTransaction({ id: 'u5', merchant: 'Razorpay Return', amount: 180, type: 'income', date: '2026-11-12' }, cats, past);
      eq(s5.category.key, 'refund');
      // 6. extractLast4
      eq(extractLast4({ raw: 'Rs.500 debited from A/c XX4521 on 28/11' }), '4521');
    },
  },
  {
    name: 'chat/classify: parseClassifyReply validates category keys & createChatHandler runs mode=classify end-to-end',
    async fn() {
      const cats = [{ key: 'eating_out', name: 'Eating Out', type: 'expense' }, { key: 'health', name: 'Health', type: 'expense' }];
      const parsed = parseClassifyReply('```json\n{"suggestions":[{"id":"t1","categoryKey":"eating_out","type":"expense","confidence":"high","reason":"Local cafe"},{"id":"t2","categoryKey":"invented_key","type":"expense"}]}\n```', cats);
      eq(parsed.length, 1);
      eq(parsed[0].categoryKey, 'eating_out');

      const handler = createChatHandler({
        env: { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon', LLM_API_KEY: 'k', AI_ALLOW_DEMO: 'true' },
        fetchImpl: async () => new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ suggestions: [{ id: 't1', categoryKey: 'health', type: 'expense', confidence: 'high', reason: 'Pharmacy shop' }] }) } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      });
      const res = { statusCode: 200, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(s) { this.body = s; } };
      await handler({ method: 'POST', headers: { 'x-forwarded-for': '1.2.3.4' }, body: { mode: 'classify', items: [{ id: 't1', merchant: 'Apollo Medicos', amount: 300, type: 'expense' }], categories: cats } }, res);
      eq(res.statusCode, 200);
      const j = JSON.parse(res.body);
      eq(j.suggestions.length, 1);
      eq(j.suggestions[0].categoryKey, 'health');
    },
  },
  {
    name: 'health: custom exercises infer muscle group, honour manual override & count in workoutVolume; unknown foods get macro estimates',
    fn() {
      eq(inferMuscleGroup('Zercher squat'), 'quads');
      eq(inferMuscleGroup('Cable pec fly'), 'chest');
      eq(inferMuscleGroup('Weird unknown move'), null);
      const v1 = workoutVolume({ exercises: [{ exerciseId: null, name: 'Zercher squat', sets: [{ reps: 8, kg: 60 }, { reps: 8, kg: 60 }] }] });
      eq(v1.byMuscle.quads, 2);
      const v2 = workoutVolume({ exercises: [{ exerciseId: null, name: 'My custom move', muscle: 'glutes', sets: [{ reps: 12, kg: 40 }] }] });
      eq(v2.byMuscle.glutes, 1);
      const v3 = workoutVolume({ exercises: [{ exerciseId: null, name: 'Zercher squat', muscle: 'none', sets: [{ reps: 8, kg: 60 }] }] });
      eq(v3.byMuscle.quads, undefined);

      const m = estimateFoodMacros('Steamed paneer momos');
      ok(m && m.kcal > 200 && m.protein > 10);
      eq(estimateFoodMacros('xy'), null);
    },
  },
  {
    name: 'life-suite: rawPairwiseDebts, Travel custom card overrides, Home custom fuel/utility & Vault other big buys',
    fn() {
      // Split: 3-way chain A->B->C collapses from 2 raw debts to 1 simplified transfer
      const ex = [
        { paidBy: 'b', amount: 1000, shares: [{ id: 'a', share: 500 }, { id: 'b', share: 500 }] },
        { paidBy: 'c', amount: 1000, shares: [{ id: 'b', share: 500 }, { id: 'c', share: 500 }] },
      ];
      eq(rawPairwiseDebts(ex, []).length, 2);
      eq(simplifyDebts(netBalances(ex, [])).length, 1);
      eq(unmatchedIncomingCredits([{ id: 'c1', type: 'income', amount: 500, merchant: 'UPI/Ramesh' }, { id: 'c2', type: 'income', amount: 90000, merchant: 'Acme Salary' }], []).length, 1);

      // Travel: unrecognised card flagged, then custom override clears flag & unlocks lounges
      const t1 = optimiseTravelCards({ accounts: [{ id: 'x1', type: 'credit_card', name: 'Local Bank Platinum' }], foreignBudgetInr: 100000 });
      eq(t1.cards[0].unrecognised, true);
      const t2 = optimiseTravelCards({ accounts: [{ id: 'x1', type: 'credit_card', name: 'Local Bank Platinum' }], foreignBudgetInr: 100000, overrides: { x1: { domesticLoungesYr: 8, intlLoungesYr: 2, spendReqQtr: 0, forexPct: 1.0 } } });
      eq(t2.cards[0].unrecognised, false);
      eq(t2.cards[0].loungeUnlocked, true);
      eq(t2.cards[0].forexPct, 1.0);

      // Home: custom local fuel bunk + custom local ISP
      const fuel = detectFuelTransactions([{ id: 'f1', type: 'expense', amount: 2000, date: '2026-11-20', merchant: 'Sri Sai Auto Fuels' }], [], ['sri sai']);
      eq(fuel.length, 1);
      const util = utilityTrends([], [{ type: 'expense', amount: 999, date: '2026-11-05', merchant: 'YouBroadband Pune' }], { youbroadband: 'broadband' });
      eq(util.length, 1);
      eq(util[0].kind, 'broadband');

      // Vault: other big purchases from unrecognised store + dismiss
      const big = spotOtherBigPurchases([{ id: 'b1', type: 'expense', amount: 18000, date: '2026-11-01', merchant: 'Decathlon Bicycle' }], [], []);
      eq(big.length, 1);
      eq(spotOtherBigPurchases([{ id: 'b1', type: 'expense', amount: 18000, date: '2026-11-01', merchant: 'Decathlon Bicycle' }], [], ['b1']).length, 0);
    },
  },

  // ------------------------------------------------------------------ QA fixes (life module)
  {
    name: 'split: a group view only counts settlements recorded in that group (no double-counting across groups)',
    fn() {
      const ab = [{ id: 'a', share: 500 }, { id: 'b', share: 500 }];
      const expenses = [
        { amount: 1000, paidBy: 'a', groupId: 'trip', shares: ab },
        { amount: 1000, paidBy: 'a', groupId: 'flat', shares: ab },
      ];
      const settlements = [{ from: 'b', to: 'a', amount: 1000 }]; // recorded under "All groups"
      eq(netBalances(expenses, settlements).b, 0); // overall: settled
      eq(netBalances(expenses, settlements, { groupId: 'trip' }).b, -500); // not applied twice (was +500)
      eq(netBalances(expenses, settlements, { groupId: 'flat' }).b, -500);
      const tagged = [{ from: 'b', to: 'a', amount: 500, groupId: 'trip' }];
      eq(netBalances(expenses, tagged, { groupId: 'trip' }).b, 0);
      eq(netBalances(expenses, tagged, { groupId: 'flat' }).b, -500);
      eq(rawPairwiseDebts(expenses, settlements, { groupId: 'trip' })[0].amount, 500);
    },
  },
  {
    name: 'split: unmatched credits skip salary/bonus/freelance by Money category and keep only plausible paybacks',
    fn() {
      const categories = [{ id: 'c-sal', key: 'salary' }, { id: 'c-biz', key: 'business' }, { id: 'c-oth', key: 'other_income' }];
      const txs = [
        { id: 's1', type: 'income', amount: 145000, merchant: 'Acme Technologies', category_id: 'c-sal', date: '2026-12-01' },
        { id: 's2', type: 'income', amount: 1500, merchant: 'Acme Technologies', category_id: 'c-sal', date: '2026-12-01' },
        { id: 'f1', type: 'income', amount: 1800, merchant: 'Freelance – design project', category_id: 'c-biz', date: '2026-12-01' },
        { id: 'b1', type: 'income', amount: 2000, merchant: 'Acme – annual bonus', date: '2026-12-01' },
        { id: 'r1', type: 'income', amount: 1299, merchant: 'Myntra refund', date: '2026-12-01' },
        { id: 'p1', type: 'income', amount: 2930, merchant: 'UPI/rahul.k@okicici', category_id: 'c-oth', date: '2026-12-02' },
        { id: 'p0', type: 'income', amount: 900, merchant: 'UPI/old friend', date: '2026-10-01' },
        { id: 'big', type: 'income', amount: 9000, merchant: 'UPI/someone', date: '2026-12-02' },
      ];
      const got = unmatchedIncomingCredits(txs, [], { categories, maxAmount: 7320 * 1.02, since: '2026-11-24' });
      eq(got.map((t) => t.id), ['p1']);
      // Without options (old callers) the text filter still drops bonus and refund credits.
      ok(!unmatchedIncomingCredits(txs, []).some((t) => t.id === 'b1' || t.id === 'r1'));
      // Auto-matching also ignores a salary credit that happens to equal a friend's balance.
      const people = [{ id: 'me', name: 'Aarav' }, { id: 'kabir', name: 'Kabir' }];
      const sal = [{ id: 'x', type: 'income', amount: 1500, merchant: 'Acme Technologies', category_id: 'c-sal' }];
      eq(findSettlementMatches(sal, { me: 1500, kabir: -1500 }, people, 'me', [], { categories }).length, 0);
      eq(findSettlementMatches(sal, { me: 1500, kabir: -1500 }, people, 'me', []).length, 1); // old behaviour without categories
    },
  },
  {
    name: 'split: suggestPayer picks the friend named in the credit, else whoever owes the most',
    fn() {
      const friends = [{ id: 'rahul', name: 'Rahul' }, { id: 'priya', name: 'Priya S' }, { id: 'kabir', name: 'Kabir' }];
      const bal = { me: 16640, rahul: -2930, priya: -6390, kabir: -7320 };
      eq(suggestPayer({ merchant: 'UPI/CR/PRIYA SHARMA' }, friends, bal), 'priya');
      eq(suggestPayer({ merchant: 'UPI/9876543210@ybl' }, friends, bal), 'kabir');
      eq(suggestPayer({ merchant: 'x' }, friends, {}), 'rahul');
      eq(suggestPayer({ merchant: 'x' }, [], bal), null);
    },
  },
  {
    name: 'split: shareGap flags exact splits that miss the bill by even a few paise',
    fn() {
      eq(shareGap(1000, computeShares(1000, 'exact', [{ id: 'a', value: 600 }, { id: 'b', value: 399.5 }])), -0.5);
      eq(shareGap(100, computeShares(100, 'equal', [{ id: 'a' }, { id: 'b' }, { id: 'c' }])), 0);
      eq(shareGap(1500, computeShares(1500, 'percent', [{ id: 'a', value: 33.33 }, { id: 'b', value: 33.33 }, { id: 'c', value: 33.34 }])), 0);
    },
  },
  {
    name: 'split: debtAging finds since when each friend has owed (and resets once they are square)',
    fn() {
      const ab = (a, b) => [{ id: 'me', share: a }, { id: 'kabir', share: b }];
      const expenses = [
        { date: '2026-11-01', amount: 1000, paidBy: 'me', shares: ab(500, 500) },
        { date: '2026-11-20', amount: 600, paidBy: 'me', shares: ab(300, 300) },
        { date: '2026-11-24', amount: 600, paidBy: 'priya', shares: [{ id: 'priya', share: 200 }, { id: 'me', share: 400 }] },
      ];
      const settlements = [{ date: '2026-11-10', from: 'kabir', to: 'me', amount: 500 }];
      const aging = debtAging(expenses, settlements, '2026-12-03');
      const kabir = aging.find((a) => a.id === 'kabir');
      eq(kabir.owes, 300);
      eq(kabir.since, '2026-11-20'); // squared up on 10 Nov, owing again from the 20 Nov bill
      eq(kabir.days, 13);
      eq(aging.find((a) => a.id === 'me').since, '2026-11-24');
      ok(!aging.some((a) => a.id === 'priya'));
      eq(aging[0].id, 'kabir'); // longest-owing first
      eq(debtAging([], [], '2026-12-03').length, 0);
    },
  },
  {
    name: 'tax: 87A eligibility counts capital gains in total income; rebate never offsets special-rate tax',
    fn() {
      // ₹11L taxable salary + ₹2L STCG = ₹13L total income → no rebate at all (was: slab tax wiped out).
      const over = compareRegimes({ salary: 1175000, stcg: 200000 });
      eq(over.newRegime.totalIncome, 1300000);
      eq(over.newRegime.rebate, 0);
      eq(over.newRegime.slabTax, 50000);
      eq(over.newRegime.totalTax, 93600);
      // ₹9L taxable + ₹2L STCG = ₹11L → rebate wipes slab tax, the 20% STCG tax stays.
      const under = compareRegimes({ salary: 975000, stcg: 200000 });
      eq(under.newRegime.slabTax, 0);
      eq(under.newRegime.totalTax, 41600);
      // Marginal relief on total income just above ₹12L: tax capped at the ₹10,000 excess.
      const edge = compareRegimes({ salary: 1265000, stcg: 20000 });
      eq(edge.newRegime.totalIncome, 1210000);
      eq(edge.newRegime.slabTax + edge.newRegime.specialTax, 10000);
      eq(edge.newRegime.totalTax, 10400);
      // Old regime ₹5L test also uses total income.
      const old = compareRegimes({ salary: 450000, stcg: 200000 });
      eq(old.oldRegime.totalIncome, 600000);
      eq(old.oldRegime.rebate, 0);
    },
  },
  {
    name: 'tax: unused basic exemption absorbs STCG first, then LTCG (resident, low normal income)',
    fn() {
      const r = compareRegimes({ otherIncome: 100000, stcg: 300000, ltcg: 200000 });
      eq(r.newRegime.specialTax, 9375); // ₹3L shortfall covers all STCG; LTCG taxed on ₹2L − ₹1.25L
      eq(r.newRegime.totalTax, 9750);
      eq(r.oldRegime.specialTax, 30000 + 9375); // ₹1.5L shortfall (₹2.5L limit) covers half the STCG
      eq(r.oldRegime.totalTax, 40950);
    },
  },
  {
    name: 'tax: surcharge uses post-deduction total income and caps the rate on equity gains at 15%',
    fn() {
      const r = compareRegimes({ salary: 5250000, basic: 2100000, sec80c: 150000, sec80ccd1b: 50000, homeLoanInterest: 200000 });
      eq(r.oldRegime.totalIncome, 4800000);
      eq(r.oldRegime.surcharge, 0); // was 10% because the ₹52.5L gross crossed ₹50L
      ok(r.newRegime.surcharge > 0);
      const rich = compareRegimes({ salary: 30000000, stcg: 1000000 });
      eq(rich.newRegime.surcharge, 2169375); // 25% on slab tax, 15% on the ₹2L STCG tax
    },
  },
  {
    name: 'tax: VDA TDS estimate uses Delta contract sizes; harvest saving uses 20% STCG then 12.5% LTCG',
    fn() {
      const v = vdaTax([{ status: 'closed', asset: 'BTC', size_contracts: 10, entry_fill: 60000, realized_pnl: 50 }], 88);
      eq(v.tdsEstimate, 528); // 10 × 0.001 BTC × $60,000 × ₹88 × 1% (was ₹5,28,000)
      eq(v.taxableGains, 4400);
      const h = harvestingIdeas([{ symbol: 'X', qty: 10, avg: 1000, ltp: 500 }], 2000, 200000);
      eq(h.potentialTaxSaved, 775); // ₹2,000 × 20% + ₹3,000 × 12.5%
    },
  },
  {
    name: 'tax: detectFromTransactions reads the Salary category, whole-word 80C hints and averages long windows',
    fn() {
      const categories = [{ id: 'c-sal', key: 'salary' }];
      const months = ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
      const txs = months.map((m) => ({ date: `${m}-01`, type: 'income', amount: 130000, merchant: 'Acme Technologies', category_id: 'c-sal' }));
      txs.push({ date: '2026-11-05', type: 'expense', amount: 900, merchant: 'Licious' });
      txs.push({ date: '2026-11-06', type: 'transfer', amount: 12500, merchant: 'PPF deposit' });
      const d = detectFromTransactions(txs, categories);
      eq(d.monthsSeen, 13);
      eq(d.salaryAnnual, 1560000); // 13 credits averaged to 12 months (was 16.9L summed)
      eq(d.sec80c, Math.round(12500 * 12 / 13));
      eq(detectFromTransactions(txs).salaryAnnual, 0); // without categories the employer name isn't recognised
    },
  },
  {
    name: 'tax: deductionHeadroom shows what filling 80C/80CCD(1B)/80D saves and whether Old would then win',
    fn() {
      const h = deductionHeadroom({ salary: 1500000, sec80c: 50000 });
      const c = h.items.find((x) => x.key === 'sec80c');
      eq(c.room, 100000);
      eq(c.oldTaxSaved, 31200); // 30% slab + 4% cess on ₹1L more 80C
      eq(h.newTotal, 97500);
      eq(h.wouldSwitch, false);
      eq(h.gainVsBest, 0);
      const hra = deductionHeadroom({ salary: 2000000, basic: 800000, hraReceived: 400000, rentPaid: 600000, homeLoanInterest: 200000 });
      eq(hra.newTotal, 192400);
      eq(hra.oldNow, 226200);
      eq(hra.oldIfFilled, 148200);
      eq(hra.wouldSwitch, true);
      eq(hra.gainVsBest, 44200);
      // 80D above the ₹50k typical cap (senior parents) is kept, not trimmed, when filling the rest.
      const sr = deductionHeadroom({ salary: 1500000, sec80d: 75000 });
      eq(sr.items.find((x) => x.key === 'sec80d').room, 0);
      ok(sr.oldIfFilled <= compareRegimes({ salary: 1500000, sec80d: 75000, sec80c: 150000, sec80ccd1b: 50000 }).oldRegime.totalTax);
    },
  },
  {
    name: 'vault: counts vehicle insurance premiums and skips non-asset categories (stays, travel, bills)',
    fn() {
      const c = classifyVault([
        { id: '1', category: 'insurance', title: 'Health', premium: 18500, expiryDate: '2027-01-15' },
        { id: '2', category: 'vehicle', title: 'Car Insurance', premium: 14800, expiryDate: '2027-03-01' },
      ], '2026-11-30');
      eq(c.annualPremiums, 33300);
      const cats = [{ id: 'cat-travel', key: 'travel' }, { id: 'cat-shop', key: 'shopping' }];
      const txs = [
        { id: 'a1', type: 'expense', amount: 11200, merchant: 'Airbnb', date: '2026-11-10', category_id: 'cat-travel' },
        { id: 'a2', type: 'expense', amount: 18000, merchant: 'Amazon', date: '2026-11-12', category_id: 'cat-travel' },
        { id: 'a3', type: 'expense', amount: 24000, merchant: 'Local Furniture Mart', date: '2026-11-15', category_id: 'cat-shop' },
      ];
      eq(spotWarrantyCandidates(txs, [], [], cats), []);
      eq(spotOtherBigPurchases(txs, [], [], cats).map((x) => x.txId), ['a3']);
    },
  },
  {
    name: 'home: utilityTrends prefers Money transactions over seeded/manual rows for the same month without double-counting',
    fn() {
      const seeded = [
        { kind: 'electricity', month: '2026-09', amount: 2500 },
        { kind: 'electricity', month: '2026-10', amount: 2600 },
        { kind: 'electricity', month: '2026-11', amount: 3490 },
      ];
      const txs = [
        { type: 'expense', date: '2026-11-05', merchant: 'BESCOM', amount: 1680 },
        { type: 'expense', date: '2026-11-20', merchant: 'BESCOM', amount: 520 },
      ];
      const trends = utilityTrends(seeded, txs);
      eq(trends.length, 1);
      eq(trends[0].latestMonth, '2026-11');
      eq(trends[0].latestAmount, 2200, 'Money transactions for 2026-11 sum together (1680+520) and replace seeded 3490');
    },
  },
];

export default { name: 'life-suite', tests };
