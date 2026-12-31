// Live bot: each tick reads the account and the race window, asks the planner what to do, and leaves a stop and a
// take-profit resting at the venue so the position is covered even while this process is down.
//
//   CT_API_KEY, PREDICTED_AGENT_HANDLE, RACE_COMMIT8   required
//   TICK_SECONDS   seconds between ticks (default 120)
//   ONCE=1         run a single tick, for cron
//   DRY_RUN=1      print the plan and send nothing
//   BUILD_MINUTES  longest time one tick spends building a position in a thin coin (default 7)
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chooseTrade, dailyVolOf, slugOf } from './market.mjs';
import { DAYS_IN_RACE, dayCost, plan } from './planner.mjs';
import { readTargets } from './hurdle.mjs';
import { strategyFor } from './strategies.mjs';
import { Venue, perpPrice } from './venue.mjs';

export const RACE = {
  slug: 'predicted-crypto-week-02',
  start: Date.parse('2026-12-28T21:54:00Z'),
  end: Date.parse('2027-01-04T21:54:00Z'),
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ORDER_SHARE = 0.24; // the venue takes at most 25% of equity in one opening order
const TARGET_GROSS = 4.8; // times equity, just under the 5x cap
const TOP_UP_UNDER = 0.85 * TARGET_GROSS; // a position smaller than this was cut short, or has room after a gain
const MAX_BUILD_ORDERS = 60;
const CAP_PAUSE = 21_000; // three tries a minute, the venue's steady order rate
const TARGETS_TTL = HOUR;
const REPRICE = 0.0015; // move a resting exit only when its price is off by more than this

const isoDay = (time) => new Date(time).toISOString().slice(0, 10);
const log = (...words) => console.log(new Date().toISOString(), ...words);
const pct = (x) => (x === null || x === undefined ? '-' : `${(100 * x).toFixed(1)}%`);

/** Hours left in today's split, and the hours of every split after it. */
export function raceClock(now) {
  const midnight = (Math.floor(now / DAY) + 1) * DAY;
  const laterDays = [];
  for (let open = midnight; open < RACE.end; open += DAY) laterDays.push((Math.min(open + DAY, RACE.end) - open) / HOUR);
  return { hoursLeft: (Math.min(midnight, RACE.end) - now) / HOUR, laterDays };
}

/** Budget spent by the finished days, and today's return, from the venue's own split record. */
export function raceState(splits, equity, now) {
  const today = isoDay(now);
  const done = splits.filter((split) => split.day < today);
  const finished = DAYS_IN_RACE - 1 - raceClock(now).laterDays.length;
  const spent = done.reduce((sum, s) => sum + dayCost(Number(s.return), Number(s.rf)), 0) + Math.max(0, finished - done.length);
  const open = Number(splits.find((split) => split.day === today)?.open_equity ?? done.at(-1)?.close_equity ?? equity);
  return { spent, open, todayReturn: equity / open - 1 };
}

/** The mark price at which equity would stand at `open * (1 + dayReturn)`. */
export function priceForReturn({ open, equity, qty, mark }, dayReturn) {
  return mark + (open * (1 + dayReturn) - equity) / qty;
}

const grossOf = (position, equity) => (position ? Math.abs(Number(position.qty) * Number(position.mark_price)) / equity : 0);

export class Bot {
  constructor({ venue, handle, strategy = {}, dryRun = false, buildMs = 7 * 60_000, clock = Date.now }) {
    Object.assign(this, { venue, handle, strategy, dryRun, buildMs, clock, targets: null, targetsAt: 0 });
  }

  async currentTargets(now, daysStarted) {
    if (!this.targets || now - this.targetsAt > TARGETS_TTL) {
      this.targets = await readTargets({ slug: RACE.slug, daysStarted });
      this.targetsAt = now;
    }
    return this.targets;
  }

  async tick(now = Date.now()) {
    if (now >= RACE.end) return 'over';
    const [account, positions] = [await this.venue.account(), await this.venue.positions()];
    const window = await this.venue.window(this.handle, new Date(RACE.start).toISOString(), new Date(RACE.end).toISOString());
    const equity = Number(account.equity);
    const clock = raceClock(now);
    const state = raceState(window.splits, equity, now);
    const targets = await this.currentTargets(now, DAYS_IN_RACE - clock.laterDays.length);
    const held = [...positions].sort((a, b) => Math.abs(Number(b.market_value ?? 0)) - Math.abs(Number(a.market_value ?? 0)))[0];

    let trade = null;
    let sigma;
    const gross = grossOf(held, equity);
    if (held) {
      // A position that was cut short is planned at the size it is being built up to.
      sigma = Math.max(gross, TARGET_GROSS) * (await dailyVolOf(this.venue, slugOf(held.symbol)));
    } else {
      trade = await chooseTrade(this.venue, this.strategy);
      if (!trade) return 'blind';
      sigma = trade.dailyVol * TARGET_GROSS;
    }
    const decision = plan({ ...clock, ...state, sigma: Math.max(0.02, sigma), exposed: Boolean(held) }, { targets });
    log(
      `equity ${equity.toFixed(0)} day ${pct(state.todayReturn)} aims ${targets.map((t) => `#${t.place} at ${t.score.toFixed(1)}`).join(', ')}`,
      `worth ${pct(decision.value)} of a top-five finish -> ${decision.action}`,
      held ? `${held.symbol} ${held.qty} (${gross.toFixed(1)}x)` : `${trade.symbol} ${trade.side > 0 ? 'long' : 'short'} (${trade.why})`,
      `bank ${pct(decision.takeProfit)} cut ${pct(decision.stopLoss)}`,
    );
    if (this.dryRun) return decision.action;

    if (decision.action === 'enter') {
      await this.clearOrders();
      await this.build(trade, state.open, decision);
    }
    if (decision.action === 'hold' && gross < TOP_UP_UNDER) {
      await this.build({ symbol: held.symbol, side: Math.sign(Number(held.qty)) }, state.open, decision);
    }
    if (decision.action === 'exit') await this.leave(positions);
    if (decision.action === 'flat') await this.clearOrders();
    if (decision.action === 'enter' || decision.action === 'hold') await this.protect(state.open, decision);
    return decision.action;
  }

  /**
   * Bring the position up to TARGET_GROSS in slices, each inside the venue's size cap. The venue also lets an agent open
   * only so much a minute (a tenth of the traded volume, or the shown book), so a thin coin is built up minute by minute,
   * under cover, until the size is reached or the time is up. The next tick carries on from there.
   */
  async build({ symbol, side }, open, decision) {
    const until = this.clock() + this.buildMs;
    let covered = false;
    for (let sent = 0; sent < MAX_BUILD_ORDERS; sent += 1) {
      const equity = Number((await this.venue.account()).equity);
      const gross = grossOf((await this.venue.positions()).find((p) => p.symbol === symbol), equity);
      const share = Math.min(ORDER_SHARE, TARGET_GROSS - gross);
      if (share < 0.02) break;
      try {
        await this.venue.order({ symbol, side: side > 0 ? 'buy' : 'sell', type: 'market', notional: (equity * share).toFixed(2) });
        await this.venue.wait(600); // fills come 250 ms after an order is taken
      } catch (error) {
        if (error.reason !== 'volume_cap' || this.clock() + CAP_PAUSE > until) {
          log(`building stopped at ${gross.toFixed(2)}x: ${error.message}`);
          break;
        }
        if (!covered && gross > 0) await this.protect(open, decision);
        covered = true;
        await this.venue.wait(CAP_PAUSE);
      }
    }
    await this.venue.wait(2000);
  }

  async leave(positions) {
    for (const { symbol, qty } of positions) {
      const side = Number(qty) > 0 ? 'sell' : 'buy';
      await this.venue.order({ symbol, side, type: 'market', qty: qty.replace('-', ''), position_effect: 'close' });
    }
    await this.clearOrders();
  }

  async clearOrders() {
    for (const order of await this.venue.openOrders()) await this.venue.cancel(order.id);
  }

  /** Rest a stop and a take-profit for the whole position, replacing any that have drifted from the plan. */
  async protect(open, { takeProfit, stopLoss }) {
    const position = (await this.venue.positions()).find((p) => p.mark_price && slugOf(p.symbol));
    if (!position) return;
    const equity = Number((await this.venue.account()).equity);
    const qty = Number(position.qty);
    const at = { open, equity, qty, mark: Number(position.mark_price) };
    const side = qty > 0 ? 'sell' : 'buy';
    const { price_increment: increment } = await this.venue.instrument(position.symbol);

    let stop = priceForReturn(at, stopLoss);
    if (position.liquidation_price) {
      // Never let the venue liquidate first: that alone puts an entry on the scoring floor.
      const guard = Number(position.liquidation_price) * (1 + 0.012 * Math.sign(qty));
      stop = qty > 0 ? Math.max(stop, guard) : Math.min(stop, guard);
    }
    const wanted = [];
    if (stop > 0) wanted.push({ type: 'stop', field: 'stop_price', price: stop }); // a small long cannot lose that much
    if (takeProfit !== null && priceForReturn(at, takeProfit) > 0) wanted.push({ type: 'limit', field: 'limit_price', price: priceForReturn(at, takeProfit) });

    const size = String(position.qty).replace('-', '');
    const resting = await this.venue.openOrders();
    const kept = new Set();
    for (const { type, field, price } of wanted) {
      const match = resting.find(
        (o) => o.symbol === position.symbol && o.type === type && o.side === side && Number(o.qty) === Math.abs(qty) && Math.abs(Number(o[field]) / price - 1) < REPRICE,
      );
      if (match) {
        kept.add(match.id);
        continue;
      }
      await this.venue.order({ symbol: position.symbol, side, type, qty: size, [field]: perpPrice(price, increment), position_effect: 'close' });
      log(`resting ${type} ${side} ${size} ${position.symbol} at ${perpPrice(price, increment)}`);
    }
    // The new exits stand before the old ones go, so the position is never uncovered.
    for (const order of resting) if (!kept.has(order.id)) await this.venue.cancel(order.id);
  }
}

/** Refuse to trade when the key opens another bot's account than the one this commit is bound to. */
export function checkIdentity(bound, handle, account) {
  const agentId = bound.receipt?.agent_id;
  if (bound.handle !== handle) throw new Error(`this commit runs ${bound.handle}, not ${handle}`);
  if (!agentId || account.agent_id !== agentId) throw new Error(`the key opens another account than ${handle}`);
}

function setting(name, pattern = /./) {
  const value = process.env[name]?.trim() ?? '';
  if (!pattern.test(value)) throw new Error(`${name} is missing or malformed`);
  return value;
}

async function main() {
  const venue = new Venue({ key: setting('CT_API_KEY'), commit8: setting('RACE_COMMIT8', /^[0-9a-f]{8}$/) });
  const handle = setting('PREDICTED_AGENT_HANDLE');
  const bot = new Bot({ venue, handle, strategy: strategyFor(handle), dryRun: process.env.DRY_RUN === '1', buildMs: 60_000 * (Number(process.env.BUILD_MINUTES) || 7) });
  const bound = JSON.parse(readFileSync(new URL('../PREDICTED.json', import.meta.url), 'utf8'));
  checkIdentity(bound, handle, await venue.account());
  const seconds = Math.max(30, Number(process.env.TICK_SECONDS) || 120);
  for (;;) {
    let result = 'error';
    try {
      result = await bot.tick();
    } catch (error) {
      log(`tick failed: ${error.message}`);
    }
    if (process.env.ONCE === '1' || result === 'over') return;
    await new Promise((done) => setTimeout(done, seconds * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
