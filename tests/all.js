// Browser test runner. Add more suites to `suites` (each: { name, tests: [{ name, fn }] }).
import smsParserSuite from './sms-parser.test.js';
import coreSuite from './core.test.js';
import ingestSuite from './ingest.test.js';
import tradeAnalyzerSuite from './trade-analyzer.test.js';
import tradeIndicatorsSuite from './trade-indicators.test.js';
import tradeCoreSuite from './trade-core.test.js';
import tradeWorkerSuite from './trade-worker.test.js';
import tradeLiveSuite from './trade-live.test.js';
import tradeAlertsSuite from './trade-alerts.test.js';
import assistantSuite from './assistant.test.js';
import newsSuite from './news.test.js';
import tradeTimingSuite from './trade-timing.test.js';
import tradeScreenerSuite from './trade-screener.test.js';
import tradeBacktestSuite from './trade-backtest.test.js';
import tradeLevelsSuite from './trade-levels.test.js';
import tradeRiskSuite from './trade-risk.test.js';
import plannerSuite from './planner.test.js';
import reportsSuite from './reports.test.js';
import stocksSuite from './stocks.test.js';
import dealsSuite from './deals.test.js';
import dealsApiSuite from './deals-api.test.js';
import dealInsightsSuite from './deal-insights.test.js';
import basketSuite from './basket.test.js';
import healthNutritionSuite from './health-nutrition.test.js';
import healthTrainingSuite from './health-training.test.js';
import healthApiSuite from './health-api.test.js';
import healthCoachSuite from './health-coach.test.js';
import lifeSuite from './life-suite.test.js';
import integrationClientsSuite from './integration-clients.test.js';
import tradeSafetyAuditSuite from './trade-safety-audit.test.js';
import tradeSafetyWorkerSuite from './trade-safety-worker.test.js';
import tradeMultiuserSuite from './trade-multiuser.test.js';
import tradePreflightSuite from './trade-preflight.test.js';
import moneyAccuracySuite from './money-accuracy.test.js';
import emailCaptureSuite from './email-capture.test.js';
import tradeGoliveSuite from './trade-golive.test.js';
import repoIntegritySuite from './repo-integrity.test.js';
import tradeChaosSuite from './trade-chaos.test.js';
import qaMoneySuite from './qa-money.test.js';
import tradeUiSuite from './trade-ui.test.js';
import moneyInsightsSuite from './money-insights.test.js';
import tradeRulesSuite from './trade-rules.test.js';
import tradeQuantSuite from './trade-quant.test.js';
import tradeQuantWorkerSuite from './trade-quant-worker.test.js';
import jobsCoreSuite from './jobs-core.test.js';
import jobsFilesSuite from './jobs-files.test.js';
import jobsPostsSuite from './jobs-posts.test.js';
import jobsApiSuite from './jobs-api.test.js';

export const suites = [smsParserSuite, coreSuite, ingestSuite, tradeAnalyzerSuite, tradeIndicatorsSuite, tradeCoreSuite, tradeWorkerSuite, tradeLiveSuite, tradeAlertsSuite, assistantSuite, newsSuite, tradeTimingSuite, tradeScreenerSuite, tradeBacktestSuite, tradeLevelsSuite, tradeRiskSuite, plannerSuite, reportsSuite, stocksSuite, dealsSuite, dealsApiSuite, dealInsightsSuite, basketSuite, healthNutritionSuite, healthTrainingSuite, healthApiSuite, healthCoachSuite, lifeSuite, integrationClientsSuite, tradeSafetyAuditSuite, tradeSafetyWorkerSuite, tradeMultiuserSuite, tradePreflightSuite, moneyAccuracySuite, emailCaptureSuite, tradeGoliveSuite, repoIntegritySuite, tradeChaosSuite, qaMoneySuite, tradeUiSuite, moneyInsightsSuite, tradeRulesSuite, tradeQuantSuite, tradeQuantWorkerSuite, jobsCoreSuite, jobsFilesSuite, jobsPostsSuite, jobsApiSuite];

export async function run(list = suites) {
  const t0 = Date.now();
  const lines = [];
  const failures = [];
  let total = 0;
  for (const suite of list) {
    lines.push(`# ${suite.name} (${suite.tests.length})`);
    for (const t of suite.tests) {
      total++;
      try {
        await t.fn();
        lines.push(`  ok   ${t.name}`);
      } catch (e) {
        const msg = (e && e.message) || String(e);
        failures.push(`${suite.name} › ${t.name}\n      ${msg}`);
        lines.push(`  FAIL ${t.name}\n      ${msg}`);
      }
    }
  }
  const failed = failures.length;
  const summary = `${failed ? 'FAIL' : 'PASS'}: ${total - failed}/${total} passed, ${failed} failed (${Date.now() - t0} ms)`;
  const text = [summary, ...(failed ? ['', 'Failures:', ...failures.map((f) => '  ' + f)] : []), '', ...lines].join('\n');
  if (typeof document !== 'undefined') {
    const el = document.getElementById('results');
    if (el) el.textContent = text;
    document.title = failed ? `FAIL ${failed}/${total}` : `PASS ${total}`;
  }
  return { total, failed, text };
}
