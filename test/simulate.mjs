// Plays the rest of the race on random prices with no drift, using the live planner, and reports where the final score
// lands. Every setting sees the same prices. Usage: node test/simulate.mjs [seconds] [seed] [daily volatility]
import { DAYS_IN_RACE, DEFAULTS, dayCost, mppmFromCosts, plan } from '../src/planner.mjs';

const GROSS = 4.8;
const COST_PER_SIDE = 0.0028; // fees and half-spread at 4.8x, charged when each side trades
const STEP = 1 / 12; // hours
const FIRST_LOOK = 4; // steps after midnight
const LOOK_EVERY = 48; // four hours; the exits rest at the venue in between
const LIQUIDATED = 0.13; // share of the day's opening equity left when the venue would step in

function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function race({ seed, dailyVol, days, spent: before, options }) {
  const next = random(seed);
  const sigma = dailyVol * GROSS;
  let spent = before;
  for (let d = 0; d < days.length; d += 1) {
    let equity = 1; // relative to the day's open
    let position = 0;
    let price = 1;
    let exits = null;
    const side = next() < 0.5 ? 1 : -1;
    const close = () => {
      equity *= 1 - COST_PER_SIDE;
      position = 0;
      exits = null;
    };
    for (let s = 0; s < Math.round(days[d] / STEP); s += 1) {
      if (s >= FIRST_LOOK && (s - FIRST_LOOK) % LOOK_EVERY === 0) {
        const state = { spent, todayReturn: equity - 1, hoursLeft: days[d] - s * STEP, laterDays: days.slice(d + 1) };
        const decision = plan({ ...state, sigma, exposed: position !== 0 }, options);
        if (decision.action === 'exit') close();
        if (decision.action === 'enter') {
          equity *= 1 - COST_PER_SIDE;
          position = (side * GROSS * equity) / price;
        }
        if (position) exits = decision;
      }
      const gaussian = Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
      const moved = price * Math.exp(dailyVol * Math.sqrt(STEP / 24) * gaussian - (dailyVol ** 2 * STEP) / 48);
      equity += position * (moved - price);
      price = moved;
      if (position && exits && (equity - 1 <= exits.stopLoss || (exits.takeProfit !== null && equity - 1 >= exits.takeProfit))) close();
      if (equity <= LIQUIDATED) return -100;
    }
    spent += dayCost(equity - 1);
  }
  return mppmFromCosts(spent, DAYS_IN_RACE);
}

const [seconds = 40, seed = 1, dailyVol = 0.06] = process.argv.slice(2).map(Number);
const [top, paid] = DEFAULTS.targets;
const settings = {
  'as shipped': {},
  'fifth place only': { targets: [{ ...top, worth: 1 }] },
  'last paid place only': { targets: [{ ...paid, worth: 1 }] },
};
const scores = Object.fromEntries(Object.keys(settings).map((name) => [name, []]));
// Midnight before the fifth split: three flat days and one of +5.05% are behind the bot.
const start = { dailyVol, days: [24, 24, 24, 21.9], spent: 3 + dayCost(0.0505) };
const until = Date.now() + seconds * 1000;
for (let i = 0; Date.now() < until; i += 1) {
  for (const [name, options] of Object.entries(settings)) scores[name].push(race({ ...start, seed: seed * 100_003 + i, options }));
}
for (const [name, list] of Object.entries(scores)) {
  const share = (bar) => `${((100 * list.filter((score) => score >= bar).length) / list.length).toFixed(1)}%`;
  console.log(`vol ${dailyVol} | ${name.padEnd(20)} | ${list.length} races |`, [5, 6.6, 10, 14, 16, 18, 20].map((bar) => `>=${bar}: ${share(bar)}`).join('  '));
}
