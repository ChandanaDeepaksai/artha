# Quant lab: strategies the bot builds, tests and trades

The Quant lab (`/trade/#/quant`) gives the trading bot strategies of its own. It builds them from simple rules, tests them on six years of real prices, lets the good ones vote together, trades the result, and takes the vote away from a strategy that stops working.

Try it without an account at `/trade/?demo#/quant`. The demo uses live Delta prices and practice money.

> [!CAUTION]
> No bot can promise a profit, and this one doesn't. In the two years it had never seen it made about 6% a year at normal risk, and more than half of the months lost money. Real results can be worse than tests. Use only money you can afford to lose. This is not investment advice.

## What to expect

Every number is after fees, GST, slippage and funding, and before tax. "Normal" risk means a full trade that hits its stop costs 1% of the account.

| | Years used to choose the rules (Jul 2020 – Dec 2024) | Years kept back until the end (Jan 2025 – Dec 2026) |
|---|---|---|
| Result a year | +15.3% | **+6.4%** |
| Worst fall | −8.4% | **−7.1%** |
| Months that made money | 50% | **46%** |
| Sharpe ratio | 1.71 | **0.85** |
| Trades | 460 | 195 (41% winners) |

The right-hand column is the one to look at. In those two years Bitcoin fell 52%, Ethereum 55%, XRP 64% and Solana 69%.

More about the kept-back years:

- With **every cost doubled**: +5.2% a year.
- With **half the risk** (0.5%): +3.3% a year, worst fall −3.7%. With **double the risk** (2%): +12.3%, worst fall −14.0%.
- On **Delta India's own prices**: +6.5% a year. The daily results match the longer Binance history almost exactly (correlation 0.999).
- On **eight coins that were never used** (BNB, DOGE, ADA, LTC, LINK, AVAX, DOT, BCH, at 0.5% risk): +2.5% a year. Weaker, but positive.

Year by year: 2020 (second half) +20%, 2021 +16%, 2022 +1%, 2023 +17%, 2024 +15%, 2025 +1%, 2026 +12%. The longest wait for a new high was 13 months.

If the future looks like the past six years, one year in nine ends in a loss. Results usually get weaker after testing, so the more useful guess is that half of the edge survives: then a year ends between −9% and +26% in nine cases out of ten, around +5% in the middle, and about 3 years in 10 lose money.

## How it works

1. **Ten ideas, 436 strategies.** Each idea is a family of rules with several speeds, directions and market checks. Together that is 522 rules.
2. **Everything is tested the way it would trade**: decisions only on finished 4-hour candles, orders at the next open, the stop checked first, and 0.109% cost per fill (Delta's 0.05% taker fee, 18% GST and 0.05% slippage), plus the funding that was really paid.
3. **An idea must pass four questions**, and one "no" is enough to fail:
   - Does it still make money when every cost is doubled?
   - Did it make money in at least 60% of the half-year stretches?
   - Is there less than a 5% chance that the result is luck?
   - Do at least 60% of its variations make money, or only a few lucky settings?
4. **The ideas that pass vote together.** A strategy is the average of a whole family, never one hand-picked setting. The average vote decides the direction and the size of one trade per coin. Below 20% agreement there is no trade; from 60% on it is a full one.
5. **Every trade has a stop** three average daily ranges away, resting on the exchange in live mode. Leverage is chosen so that the liquidation price is at least twice as far away as the stop.
6. **Each strategy is followed from the day it joins.** If its results fall far below what its tests predicted, it loses its vote.
7. **Once a month the server searches again** on all prices up to that day. New ideas that pass are only watched for 60 days before they get a vote.

### The ten ideas

| Idea | In one line | Years used | Kept back | Votes? |
|---|---|---|---|---|
| Trend vote | Go with the direction when several look-back periods agree | +14.8% | +9.3% | yes |
| Moving-average trend | Stay on the right side of a slow average | +15.0% | +7.7% | yes |
| Momentum burst | Follow an unusually large move for a few days | +13.5% | +7.4% | yes |
| Quiet-then-break | Follow a break out of an unusually tight range | +11.9% | +5.7% | yes |
| Breakout | Follow a close beyond the range of recent weeks | +14.5% | +3.5% | yes |
| Relative strength | Buy the strongest coin if it rises, short the weakest if it falls | +8.4% | +2.4% | yes |
| Strong vs weak | Hold the strongest coin against the weakest | +5.0% | 0.0% | starts on trial |
| Against the crowd | Trade against expensive funding | +2.8% | +2.8% | no |
| Buy the dip in a trend | Buy sharp dips above a slow average | +0.4% | +0.2% | no |
| Range fade | Bet on a return to the average in quiet markets | −1.7% | −0.4% | no |

Also tried and dropped: hours of the day and days of the week (smaller than the fees), hourly bursts, buying after crashes, and earning funding while hedged.

### Why it doesn't trade the best backtest

Because the best one so far often isn't the best one next. Measured on the same prices since mid-2021: every half year, take the strategy with the best record up to that day and follow it for the next half year.

| | A year | Sharpe |
|---|---|---|
| Follow the best strategy so far | +4.0% | 0.85 |
| Follow the ten best so far | +6.2% | 1.09 |
| Let the six families vote (what the bot does) | +9.5% | 1.16 |

In 5 of those 11 half-years the previous winner ended up in the worse half of all 436 strategies. (The vote has a small advantage in this table: 2021–2024 are among the years it was chosen on.) Delta's own history is shorter, and there it is worse: by the standard test for this, the probability of backtest overfitting, picking the best-looking strategy would be a mistake 68% of the time, against 14% on the long history.

To check that the four questions really filter out luck, they were asked on 36 made-up markets without any pattern. Two of 324 ideas passed (`--noise` below repeats this).

## Switching it on

**Once, for the site**

1. Supabase → SQL Editor → run [`supabase/migrations/20261223_trade_quant.sql`](../supabase/migrations/20261223_trade_quant.sql). It's safe to run again. Then run [`supabase/tests/verify_trade_rls.sql`](../supabase/tests/verify_trade_rls.sql); it must end with only `ok:` lines.
2. Push the code, then restart the worker: `cd ~/artha && git pull && sudo systemctl restart artha-trade`.

**Then, in the app**

1. **Trade → Quant lab** → switch it on. Autopilot must be on too.
2. Choose the risk per trade (0.5%, 1% or 2%) and the fall at which it stops opening trades (15% unless you change it). It never risks more than your account's own limit on the Autopilot page.
3. Let it trade on paper. The server counts 30 days and 10 finished trades.

**Real money** needs all of this, checked on the server and not in the browser:

- the finished paper trial, and your approval in the Quant lab (you type LIVE);
- Trading mode set to Live and automatic trading allowed, on the Autopilot page;
- everything live trading needed before: the worker's three switches, your key, the canary limits (see [OPERATIONS_RUNBOOK.md](OPERATIONS_RUNBOOK.md)).

Every order also passes the same risk check, your own trading rules, the daily loss limit and the kill switch as any other trade. The strategies add nothing to what the bot may do.

With the canary limits (one position, at most \$100) the strategies can't trade as tested, because they normally hold up to four coins. The canary shows that orders work, not that the strategies earn money.

**Switching it off** opens no new trades. Trades that are open are still closed when their signal ends, or at once with *Close it now*.

## Good to know

- **It is slow on purpose.** About two trades a week over all four coins, typically held for five days. Quiet weeks are normal.
- **Small accounts** can't trade every coin: one BTC contract may be too big for the risk you chose. The page says so and names the amount needed.
- **Your own trades come first.** The strategies stay out of a coin you already hold in Artha.
- **After a stop** or when you close a trade yourself, the same side is left alone for 24 hours.
- **Two records.** "Following the votes exactly" replays the rules on real prices since you switched them on, with fees and funding. "Trades finished" is what the bot really did. Delta charges or pays funding every few hours; the app's own profit figures don't include it, so the two differ a little.
- **On testnet** the signals still come from the real market, only the orders go to the test exchange.
- **Tax** isn't included anywhere. Ask your CA how gains from crypto futures are taxed.

## Limits of the tests

- Six years are one market history, with two bull markets and two bear markets. The next years can be different.
- The tests assume fills at the candle's open plus 0.05%. In a crash the real price can be much worse than the stop.
- The long history is from Binance, because Delta India's starts in 2024. Prices on the two are nearly the same, funding isn't always.
- The four coins are today's survivors. Coins that collapsed aren't in the tests.
- The kept-back years were opened once. They can't be used again to judge a changed version of these rules; only new months can.

## Check it yourself

```bash
node scripts/quant-research.mjs           # downloads the prices (once a day) and prints the numbers above
node scripts/quant-research.mjs --write   # also updates the results shown in the app
node scripts/quant-research.mjs --noise   # also runs the search on 36 made-up markets (about five minutes)
```

It needs Node 20 or newer and nothing else.

## Where things are

| Part | File |
|---|---|
| Rules and families | `public/trade/js/core/quant/strategies.js` |
| Votes → position, and the history test | `public/trade/js/core/quant/book.js` |
| Statistics (Sharpe, luck, overfitting, bootstrap) | `public/trade/js/core/quant/evidence.js` |
| The four questions and the monthly search | `public/trade/js/core/quant/research.js` |
| Following each strategy | `public/trade/js/core/quant/monitor.js` |
| Votes → orders (server and demo share it) | `public/trade/js/core/quant/trader.js` |
| The server's strategy trader | `worker/quant.js` |
| Search on its own thread, price downloads | `worker/quant-thread.js`, `worker/lib/research.js`, `worker/lib/history.js` |
| Page | `public/trade/js/pages/quant.js` |
| Tests | `tests/trade-quant.test.js`, `tests/trade-quant-worker.test.js` |

The monthly search downloads about 4 MB from Binance's public archive (`data.binance.vision`). It runs on its own thread, takes from half a minute to a few minutes depending on the server, and needs roughly 250 MB of memory while it runs. If the archive can't be reached it uses Delta's own shorter history, and says so.
