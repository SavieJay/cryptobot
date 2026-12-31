// What the places aimed at will probably need, read from the public race board.
import { DAYS_IN_RACE, DEFAULTS, mppmFromCosts } from './planner.mjs';

// worth: the share of a top-five prize that clearing the place adds. drift: how much its bar rises per day left as the
// field trades on. spread: how unsure the bar is per day left. Both come from playing the board of 31 December forward.
const PLACES = [
  { place: 5, worth: 0.86, drift: 0.6, spread: 0.6 },
  { place: 50, worth: 0.14, drift: 0, spread: 0.4 },
];

/**
 * The board shows MPPM over the days so far. Restate a place's score as if that entry stayed flat to the end, then add
 * its drift for the days left: the uncertainty is widest early and closes by the deadline.
 */
export function targetFrom(scoreNow, daysStarted, { place, worth, drift, spread }) {
  const daysLeft = Math.max(0, DAYS_IN_RACE - daysStarted);
  const spent = daysStarted * Math.exp((-scoreNow * 9) / 365);
  return { place, score: mppmFromCosts(spent + daysLeft) + drift * daysLeft, sd: 0.5 + spread * daysLeft, worth };
}

export async function readTargets({ slug, daysStarted, fetcher = fetch }) {
  try {
    const url = `https://make.fun/api/competitions/${slug}/leaderboard`;
    const response = await fetcher(url, { signal: AbortSignal.timeout(30_000) });
    const { entries } = await response.json();
    const scores = entries.filter((entry) => entry.ranked).map((entry) => entry.values?.mppm_gamma10 ?? -100);
    scores.sort((a, b) => b - a);
    if (scores.length < PLACES.at(-1).place) throw new Error(`only ${scores.length} ranked entries`);
    return PLACES.map((aim) => targetFrom(scores[aim.place - 1], daysStarted, aim));
  } catch (error) {
    console.error(`race board unread, default targets kept: ${error.message}`);
    return DEFAULTS.targets;
  }
}
