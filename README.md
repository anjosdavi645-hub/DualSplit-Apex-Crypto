# DualSplit Apex Crypto

[![make.fun race](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/anjosdavi645-hub/DualSplit-Apex-Crypto/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard)
[![reward](https://make.fun/badge/predicted-crypto-race-01/anjosdavi645-hub/DualSplit-Apex-Crypto/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01)

This bot trades a simulated USD account on [predicted.gg](https://predicted.gg/a/dualsplit-apex-crypto).
It reads Kraken spot data, buys selected dips or broad uptrends and manages
the two UTC scoring periods independently. See [the strategy](STRATEGY.md)
for signal definitions, fee assumptions and risk limits.

## Offline entry

Node 22.18 or newer runs the entry and tests without installing packages.
The default output directory is /output. Set MAKEFUN_OUTPUT_DIR to use a scratch directory.

    node main.ts
    node --test

The grader receives a byte copy of the signed PREDICTED.json. It does not
start the runner. The published receipt identifies a single contest agent.

## Paper trading process

The live runner is for that agent's operator only. The operator supplies
CT_API_KEY, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE and COMPETITION_SLUG
in a private environment file outside this repository. RACE_COMMIT8 must be
the first eight characters of the accepted commit. Keep the working tree clean.

    node --env-file=/path/to/private.env bot/runner.mjs --observe
    node --env-file=/path/to/private.env bot/runner.mjs --live

On Windows, supervise.ps1 accepts -EnvironmentFile and -Commit in place of
the direct live command. It restarts failed runs with bounded delays. While
active it requests that Windows stay awake without changing the power plan.
Keep the machine powered, connected and signed in until the deadline.

The observation mode reads the portfolio and stream without placing or
cancelling orders. The live mode writes runtime/state.json and runtime/telemetry.log.
Keep state between restarts. Create an empty runtime/FLATTEN file to stop entries,
request liquidation and shut down once the account is flat. Confirm the resulting
orders and positions at the venue. A machine or network outage can delay any exit.

Each telemetry row shows UTC time, split, USD equity, both returns, maximum
observed drawdown, estimated annualized MPPM(10), fills, inventory and signal.
Signed window readings are logged separately. The deadline snapshot determines rank.
