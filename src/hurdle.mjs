// What the last paid place will probably need, read from the public race board.
import { DAYS_IN_RACE, DEFAULTS, mppmFromCosts } from './planner.mjs';

const PAID_PLACES = 50;
const DRIFT_PER_DAY = 0.9; // how much the bar rises per day left, because the field keeps trading and re-entering

/**
 * The board shows MPPM over the days so far. Restate the 50th score as if that entry stayed flat to the end, then add
 * room for the days left: the uncertainty is widest early and closes by the deadline.
 */
export function hurdleFrom(score50, daysStarted) {
  const daysLeft = Math.max(0, DAYS_IN_RACE - daysStarted);
  const spent = daysStarted * Math.exp((-score50 * 9) / 365);
  const ifFlat = mppmFromCosts(spent + daysLeft);
  return { hurdle: ifFlat + DRIFT_PER_DAY * daysLeft, hurdleSd: 0.5 + 0.6 * daysLeft };
}

export async function readHurdle({ slug, daysStarted, fetcher = fetch }) {
  try {
    const url = `https://make.fun/api/competitions/${slug}/leaderboard`;
    const response = await fetcher(url, { signal: AbortSignal.timeout(30_000) });
    const { entries } = await response.json();
    const scores = entries.filter((entry) => entry.ranked).map((entry) => entry.values?.mppm_gamma10 ?? -100);
    scores.sort((a, b) => b - a);
    if (scores.length < PAID_PLACES) throw new Error(`only ${scores.length} ranked entries`);
    return hurdleFrom(scores[PAID_PLACES - 1], daysStarted);
  } catch (error) {
    console.error(`race board unread, default hurdle kept: ${error.message}`);
    return { hurdle: DEFAULTS.hurdle, hurdleSd: DEFAULTS.hurdleSd };
  }
}
