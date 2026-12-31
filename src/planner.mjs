// Race planner: when to hold leveraged exposure and where to bank or cut it, solved from the scoring rule itself.
//
// The race scores a week of daily returns r_t with
//   MPPM = (365 / (1 - 10)) * ln(mean over days of ((1 + r_t) / (1 + rf_t))^(1 - 10))
// so each day spends a "cost" g = (1 + r)^-9 from a fixed budget: a flat day costs 1, a +10% day costs 0.42 and a
// -10% day costs 2.58. Places are what count, so the planner maximises the expected worth of the final MPPM: each
// target place adds its worth once its uncertain bar is cleared. Prices are a fair game (no drift is assumed).

export const DAYS_IN_RACE = 8;
const GAMMA_EXPONENT = 9;
const ANNUAL = 365 / GAMMA_EXPONENT;

export const DEFAULTS = {
  // Expected final MPPM of each place aimed at, how unsure that is, and what clearing it adds (1 in all).
  targets: [
    { place: 5, score: 18, sd: 2.9, worth: 0.86 },
    { place: 50, score: 6.6, sd: 2.1, worth: 0.14 },
  ],
  roundTripCost: 0.0061, // equity fraction paid to enter and leave at full exposure (fees and spread)
  maxLoss: 0.4, // deepest loss of the day's opening equity ever planned for
  stepsPerDay: 48,
};

/** The day's cost against the budget for return `r`, given the risk-free return `rf` of the same day. */
export function dayCost(r, rf = 0) {
  return r <= -1 ? Infinity : ((1 + r) / (1 + rf)) ** -GAMMA_EXPONENT;
}

/** Annualised MPPM (gamma = 10) when the days' costs add up to `total`. */
export function mppmFromCosts(total, days = DAYS_IN_RACE) {
  return -ANNUAL * Math.log(total / days);
}

/** Standard normal distribution function (Abramowitz and Stegun 26.2.17). */
export function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = Math.exp((-z * z) / 2) * 0.3989422804014327 * poly;
  return z >= 0 ? 1 - tail : tail;
}

const E_MIN = -0.8; // log equity relative to the day's open
const E_STEP = 0.01;
const E_COUNT = 171;
const X_STEP = 0.025; // spent budget
const logEquityAt = (i) => E_MIN + i * E_STEP;

function interpolate(values, position) {
  if (position <= 0) return values[0];
  if (position >= values.length - 1) return values[values.length - 1];
  const low = Math.floor(position);
  return values[low] + (values[low + 1] - values[low]) * (position - low);
}

/**
 * Solve one day backwards on a log-equity lattice.
 * `endValue(r)` is the value of closing the day at return r; `sigma` the daily volatility of equity when exposed.
 * Returns the value now, flat and exposed, plus the exposed state's hold/exit decision at the current time.
 */
export function solveDay({ hoursLeft, sigma, endValue, cost, maxLoss, stepsPerDay }) {
  const steps = Math.max(1, Math.round((hoursLeft / 24) * stepsPerDay));
  const move = sigma * Math.sqrt(hoursLeft / 24 / steps);
  const up = (1 - Math.exp(-move)) / (Math.exp(move) - Math.exp(-move)); // keeps expected equity unchanged
  const shift = move / E_STEP;
  const half = cost / 2 / E_STEP;
  const floorIndex = Math.ceil((Math.log(1 - maxLoss) - E_MIN) / E_STEP);

  const last = Float64Array.from({ length: E_COUNT }, (_, i) => endValue(Math.exp(logEquityAt(i)) - 1));
  let flat = last;
  let exposed = last;
  let holds = new Uint8Array(E_COUNT);
  for (let s = 0; s < steps; s += 1) {
    const nextFlat = new Float64Array(E_COUNT);
    const nextExposed = new Float64Array(E_COUNT);
    holds = new Uint8Array(E_COUNT);
    const hold = new Float64Array(E_COUNT);
    for (let i = 0; i < E_COUNT; i += 1) {
      hold[i] = up * interpolate(exposed, i + shift) + (1 - up) * interpolate(exposed, i - shift);
    }
    for (let i = 0; i < E_COUNT; i += 1) {
      const leave = interpolate(flat, i - half);
      const enter = i > floorIndex ? interpolate(hold, i - half) : 0;
      holds[i] = i > floorIndex && hold[i] > leave + 1e-9 ? 1 : 0;
      nextExposed[i] = holds[i] ? hold[i] : leave;
      nextFlat[i] = Math.max(flat[i], enter);
    }
    flat = nextFlat;
    exposed = nextExposed;
  }
  return { flat, exposed, holds, stay: last };
}

const remembered = new Map(); // tomorrow's values depend only on the setup, so one solve serves a whole day of ticks

/** Value of starting tomorrow flat, by budget spent. Volatility is rounded to 1% so small changes reuse a solve. */
function futureValues({ laterDays, sigma, options }) {
  const rounded = Math.max(0.01, Math.round(sigma * 100) / 100);
  const key = JSON.stringify([laterDays, rounded, options]);
  if (!remembered.has(key)) {
    if (remembered.size > 50) remembered.clear();
    remembered.set(key, solveFuture({ laterDays, sigma: rounded, options }));
  }
  return remembered.get(key);
}

function solveFuture({ laterDays, sigma, options }) {
  const reward = (spent) =>
    options.targets.reduce((sum, { score, sd, worth }) => sum + worth * normalCdf((mppmFromCosts(spent) - score) / sd), 0);
  const size = Math.ceil((DAYS_IN_RACE * 1.6) / X_STEP);
  let value = Float64Array.from({ length: size }, (_, i) => reward(Math.max(1e-6, i * X_STEP)));
  for (const hours of [...laterDays].reverse()) {
    const after = value;
    value = Float64Array.from({ length: size }, (_, i) => {
      const spent = i * X_STEP;
      const day = solveDay({
        hoursLeft: hours,
        sigma,
        cost: options.roundTripCost,
        maxLoss: options.maxLoss,
        stepsPerDay: 24,
        endValue: (r) => interpolate(after, (spent + dayCost(r)) / X_STEP),
      });
      return interpolate(day.flat, -E_MIN / E_STEP);
    });
  }
  return value;
}

/**
 * The plan for this moment.
 * spent: budget used by the finished days. todayReturn: equity over the day's open, less one. hoursLeft: until the
 * day's split closes. laterDays: hours of each split after today. sigma: daily volatility of equity when exposed.
 * exposed: whether a position is open now.
 */
export function plan({ spent, todayReturn, hoursLeft, laterDays, sigma, exposed }, overrides = {}) {
  const options = { ...DEFAULTS, ...overrides };
  const next = futureValues({ laterDays, sigma, options });
  const day = solveDay({
    hoursLeft,
    sigma,
    cost: options.roundTripCost,
    maxLoss: options.maxLoss,
    stepsPerDay: options.stepsPerDay,
    endValue: (r) => interpolate(next, (spent + dayCost(r)) / X_STEP),
  });
  const here = (Math.log(1 + todayReturn) - E_MIN) / E_STEP;
  const index = Math.min(E_COUNT - 1, Math.max(0, Math.round(here)));
  const value = interpolate(exposed ? day.exposed : day.flat, here);

  if (!exposed) {
    // Enter only when exposure beats staying flat for good by more than lattice noise.
    const enter = day.holds[index] === 1 && value > interpolate(day.stay, here) + 0.002;
    return { action: enter ? 'enter' : 'flat', value, ...bounds(day.holds, index, options.maxLoss) };
  }
  if (!day.holds[index]) return { action: 'exit', value, takeProfit: null, stopLoss: null };
  return { action: 'hold', value, ...bounds(day.holds, index, options.maxLoss) };
}

/** Nearest day returns above and below `index` at which holding stops being worth it. */
function bounds(holds, index, maxLoss) {
  let above = index;
  while (above < holds.length && holds[above]) above += 1;
  let below = index;
  while (below >= 0 && holds[below]) below -= 1;
  const takeProfit = above < holds.length ? Math.exp(logEquityAt(above)) - 1 : null;
  const stopLoss = Math.max(-maxLoss, below >= 0 ? Math.exp(logEquityAt(below)) - 1 : -maxLoss);
  return { takeProfit, stopLoss };
}
