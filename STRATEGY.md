# Trading the UTC boundary

The objective is positive excess return in both half-days. For split return r
and risk-free return f, the loss term is ((1 + r) / (1 + f)) raised to -9.
The score is -365/9 times the natural log of the mean loss term. Drawdown
breaks a score tie. A positive return on both days does not guarantee a prize.

## Price and liquidity

Kraken one-minute OHLC initializes each series. WebSocket v2 ticker messages
supply best quotes and trade messages update candles. The engine trades only
BTC-USD, ETH-USD and SOL-USD. Every order needs a current active crypto spot
listing at predicted.gg. PAXG is deliberately outside this basket. The audited
list returned no perpetuals, so a bearish signal reduces exposure to cash.

Volatility is the square root of summed squared log returns over 1, 5 and
15 minutes. Blend per-minute 5- and 15-minute estimates for inverse risk
weights. A relative strength adjustment rewards outperformance over 5 and
15 minutes. An individual instrument can receive at most 46% of equity.

Two or three rising instruments can activate 66% or 85% gross exposure.
Each needs price above EMA5 above EMA15, a positive three-minute fast EMA
slope, sufficient momentum and ten-minute Kaufman efficiency of at least 0.48.
A separate dip setup needs a 0.45% to 1% discount to the average of EMA15 and
15-minute VWAP, z <= -1.15, easing selling and improving quoted imbalance.
It can use 36% gross. New exposure starts in thirds and can take more slices
when actual volume is thin. Mixed markets permit small passive probes for
execution quality. A correlated breakdown overrides entries.

## Execution costs and limits

The [fee schedule](https://predicted.gg/docs/fees) charges 10 bp each way.
Paying that twice consumes 0.20% of a round trip at unchanged prices.
The [fill model](https://predicted.gg/docs/fill-model) checks an opening
order at sample time against 25% of equity and the larger of displayed
touch quantity and 10% of eligible volume in the previous 60 seconds.
The engine uses a 21% ceiling, a reduced share of the last 50 seconds of
observed volume and at least 60 seconds between accepted entries. It cannot
observe the simulator's exact trade set or guarantee a fill or acceptance.

An ordinary reduction rests at the ask. On a stop or final wind-down,
the venue exempts a reducing order from both caps. Request the remaining
quantity exactly using a marketable limit, then reconcile and reprice any
unfilled balance. Outstanding cancels can still fill. Only one race order
may be outstanding. State records each intent before any network write.

## Risk and schedule

| UTC date | First lock | 75% trailing rule | Final rule | Flat by |
| --- | --- | --- | --- | --- |
| Dec 22 | +0.70% protects +0.40% | From +1.25%, minimum +0.94% | Exit at +2% | 23:45 |
| Dec 23 | +0.75% protects +0.45% | From +1.50% | 85% trailing from +2.50% | 11:40 |

Begin ordinary liquidation ten minutes early. Use urgent pricing in the last
three minutes. Stay flat through 00:05, then record a new equity baseline.
At -0.75% from the baseline or -0.90% from the peak, flatten and wait at least
30 minutes. Only a flat account back inside both limits can re-enter at half
size. The second brake or a triggered profit lock ends trading for that split.
These are instructions to exit, not guaranteed execution prices.

The targets are 6–10 and 8–14 fills, including partial fills. At 10:45 UTC
the second day, fewer than 12 fills allow smaller probes with a shorter
holding period. Entry filters and stops take priority. The official minimum
is 10 fills and 80% of accepted orders correctly tagged. All race orders use
the commit prefix plus a persistent monotonic counter.
