// Independent check of the planner: play whole races on random prices with no drift and compare how often the final
// score clears the hurdle with the chance the planner claimed at the start. Usage: node test/simulate.mjs [races]
import { DAYS_IN_RACE, dayCost, mppmFromCosts, normalCdf, plan } from '../src/planner.mjs';

const GROSS = 4.32;
const COST_PER_SIDE = 0.0025; // fees and half-spread on 4.3x exposure, charged when each side trades
const STEP_HOURS = 1 / 12;
const TICK_STEPS = 6; // the bot looks every half hour here; its exits rest at the venue in between

function gaussian() {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

export function race({ dailyVol, days, flatDays, hurdle }) {
  const sigma = dailyVol * GROSS;
  let spent = flatDays;
  let trades = 0;
  let first = null;
  for (let d = 0; d < days.length; d += 1) {
    let equity = 1; // relative to the day's open
    let position = 0; // units of a coin priced at `price`, signed
    let price = 1;
    let exits = null;
    const side = Math.random() < 0.5 ? 1 : -1;
    const steps = Math.round(days[d] / STEP_HOURS);
    const close = () => {
      equity *= 1 - COST_PER_SIDE;
      position = 0;
      exits = null;
    };
    for (let s = 0; s < steps; s += 1) {
      if (s % TICK_STEPS === 0) {
        const exposed = position !== 0;
        const state = { spent, todayReturn: equity - 1, hoursLeft: days[d] - s * STEP_HOURS, laterDays: days.slice(d + 1) };
        const decision = plan({ ...state, sigma, exposed }, hurdle);
        first ??= decision.chance;
        if (decision.action === 'exit') close();
        if (decision.action === 'enter') {
          equity *= 1 - COST_PER_SIDE;
          position = (side * GROSS * equity) / price;
          trades += 1;
        }
        if (position) exits = decision;
      }
      const next = price * Math.exp(dailyVol * Math.sqrt(STEP_HOURS / 24) * gaussian() - (dailyVol ** 2 * STEP_HOURS) / 48);
      equity += position * (next - price);
      price = next;
      if (position && exits && (equity - 1 <= exits.stopLoss || (exits.takeProfit !== null && equity - 1 >= exits.takeProfit))) close();
      if (equity <= 0.05) return { chance: 0, first, trades, score: -100 };
    }
    spent += dayCost(equity - 1);
  }
  const score = mppmFromCosts(spent, DAYS_IN_RACE);
  return { chance: normalCdf((score - hurdle.hurdle) / hurdle.hurdleSd), first, trades, score };
}

const races = Number(process.argv[2]) || 400;
const hurdle = { hurdle: 10, hurdleSd: 2.9 };
for (const dailyVol of [0.045, 0.06]) {
  const results = Array.from({ length: races }, () => race({ dailyVol, days: [12.5, 24, 24, 24, 21.9], flatDays: 3, hurdle }));
  const mean = (pick) => results.reduce((sum, r) => sum + pick(r), 0) / races;
  const won = mean((r) => r.chance);
  const error = Math.sqrt(mean((r) => (r.chance - won) ** 2) / races);
  console.log(
    `daily vol ${dailyVol}: planner says ${(100 * results[0].first).toFixed(1)}%, simulated ${(100 * won).toFixed(1)}% +/- ${(100 * error).toFixed(1)}`,
    `| score above 0: ${(100 * mean((r) => (r.score > 0 ? 1 : 0))).toFixed(0)}%, trades a race: ${mean((r) => r.trades).toFixed(1)}`,
  );
}
