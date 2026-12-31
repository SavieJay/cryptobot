// Which perp to hold, and which way.
//
// Thirty days of hourly prices over fifteen coins showed no trend rule with an edge that stood out from noise, so the
// direction is chosen for the race instead. Places are relative: when the bots in profit on a coin nearly all lean one
// way, copying them cannot catch them, because the bar rises whenever the trade pays. Leaning the other way wins
// exactly when the leaders give ground. With no lopsided field the 12-hour trend decides.

export const COINS = ['zec', 'near', 'hype', 'uni', 'aave'];
const LOPSIDED = { fade: 0.85, follow: 0.6 }; // a crowd is only worth fading when nearly everyone is in it
const MIN_CROWD = 100;

export const symbolOf = (slug) => `${slug.toUpperCase()}-PERP.HYPERLIQUID`;
export const slugOf = (symbol) => symbol.split('-')[0].toLowerCase();

/** Daily volatility and the 12-hour trend in standard deviations, from evenly spaced 15-minute prices. */
export function measure(points) {
  const prices = points.map((point) => Number(point.price)).filter((price) => price > 0);
  const moves = prices.slice(1).map((price, i) => Math.log(price / prices[i]));
  const recent = moves.slice(-3 * 96); // three days
  const variance = recent.reduce((sum, move) => sum + move * move, 0) / recent.length;
  const dailyVol = Math.sqrt(variance * 96);
  const trend = moves.slice(-48).reduce((sum, move) => sum + move, 0) / (dailyVol * Math.sqrt(0.5));
  return { dailyVol, trend };
}

/** +1 long or -1 short, with the reason. A lopsided field of profitable bots is faded or followed; else the trend rules. */
export function chooseSide(winners, trend, crowd = 'fade') {
  const lean = crowd === 'follow' ? 1 : -1;
  const lopsided = LOPSIDED[crowd];
  const size = winners.long + winners.short;
  const longShare = size ? winners.long / size : 0.5;
  if (size >= MIN_CROWD && longShare >= lopsided) return { side: lean, why: `winners ${Math.round(longShare * 100)}% long` };
  if (size >= MIN_CROWD && longShare <= 1 - lopsided) return { side: -lean, why: `winners ${Math.round(100 - longShare * 100)}% short` };
  return { side: trend >= 0 ? 1 : -1, why: `12h trend ${trend.toFixed(2)} sd` };
}

/** The most volatile coin that can be read now: with leverage capped, volatility is what makes a target reachable. */
export async function chooseTrade(venue, { coins = COINS, crowd = 'fade' } = {}) {
  const views = [];
  for (const slug of coins) {
    try {
      const [chart, page] = [await venue.prices(slug, '7d'), await venue.asset(slug)];
      const { dailyVol, trend } = measure(chart.points);
      views.push({ slug, symbol: symbolOf(slug), dailyVol, ...chooseSide(page.stats.winners, trend, crowd) });
    } catch (error) {
      console.error(`${slug} skipped: ${error.message}`);
    }
  }
  return views.sort((a, b) => b.dailyVol - a.dailyVol)[0] ?? null;
}

export async function dailyVolOf(venue, slug) {
  return measure((await venue.prices(slug, '7d')).points).dailyVol;
}
