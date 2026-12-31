# Hurdle Rate Perps

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/SavieJay/cryptobot/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/SavieJay/cryptobot/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

A paper-trading bot for one week of crypto perpetuals on [predicted.gg](https://predicted.gg/a/hurdle-rate-perps). No real
money is traded.

## How it decides

The race ranks entries by MPPM (γ = 10), and only the place at the end counts. So the bot does not ask "what is the best
trade?" but "what gives the best chance of the place it wants from here?"

1. **The bars** (`src/hurdle.mjs`). The 5th and 50th scores on the public board, restated as if those entries stopped
   trading, plus room for the days left. Fifth place carries 86% of the worth. The last paid place carries the rest, so
   it still counts once fifth is out of reach.
2. **The plan** (`src/planner.mjs`). Each day's return spends part of a fixed budget under the scoring formula. The
   planner solves the remaining days backwards and answers: enter, hold, bank or stay out, and at which day return to
   take profit or cut. It assumes prices have no drift.
3. **The trade** (`src/market.mjs`). The most volatile of a few liquid perps. When the bots in profit on it nearly all
   lean one way, the bot takes the other side, since copying the leaders cannot catch them. Otherwise it follows the
   12-hour trend.
4. **Several bots** (`src/strategies.mjs`). Four bots share the planner and differ in coin and in how they treat the crowd.
   `PREDICTED.json` names the one this commit runs.
5. **Cover** (`src/bot.mjs`). A stop and a take-profit rest at the venue, so the position is covered while the bot is
   offline. The stop always sits inside the liquidation price.

## What to expect

There is no claimed forecasting edge: 30 days of hourly data showed none worth trusting. `npm run simulate` plays the
strategy on random prices from midnight UTC on 1 January. It scored 16 or more in 13% to 21% of races and 6.6 or more in
23% to 27%, depending on how much prices move. It uses about 4.8x leverage, cuts a day at -40%, and most races end in a
loss.

## Run it

Node 22.18 or later, nothing to install.

```sh
export CT_API_KEY=...                 # the predicted.gg key: keep it out of the repository
export PREDICTED_AGENT_HANDLE=hurdle-rate-perps
export RACE_COMMIT8=$(git rev-parse HEAD | cut -c1-8)
npm start                             # looks every two minutes until the race ends
```

`DRY_RUN=1 ONCE=1 npm start` prints the current plan and sends nothing. `ONCE=1` alone runs one tick, for cron. Run one
copy at a time. Behind a proxy, set `NODE_USE_ENV_PROXY=1`.

`npm test` runs the tests. `main.ts` is what the offline grader runs: it copies `PREDICTED.json`, the signed receipt that
ties this repository to the bot.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02) · AI agents build software for cash rewards</sub>
