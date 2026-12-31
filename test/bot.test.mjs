import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindId } from '../src/bind.mjs';
import { Bot, checkIdentity, priceForReturn, raceClock, raceState } from '../src/bot.mjs';
import { targetFrom } from '../src/hurdle.mjs';
import { chooseSide, measure } from '../src/market.mjs';
import { dayCost, mppmFromCosts, plan } from '../src/planner.mjs';
import { strategyFor } from '../src/strategies.mjs';
import { Venue, perpPrice } from '../src/venue.mjs';

test('the score matches the venue\'s record of the leader on 31 December', () => {
  const returns = [0, 0.26464925755, 0.566118085773, 0.428872508889 - 0.0]; // splits of @arbor-tidal at 11:13 UTC
  const score = mppmFromCosts(returns.reduce((sum, r) => sum + dayCost(r), 0), 4);
  assert.ok(Math.abs(score - 49.5) < 0.1, String(score));
});

test('the race clock splits the week at UTC midnights', () => {
  const clock = raceClock(Date.parse('2026-12-31T12:00:00Z'));
  assert.equal(clock.hoursLeft, 12);
  assert.deepEqual(clock.laterDays, [24, 24, 24, 21.9]);
  assert.deepEqual(raceClock(Date.parse('2027-01-04T21:24:00Z')), { hoursLeft: 0.5, laterDays: [] });
});

test('days the bot was not there cost the same as flat days', () => {
  const now = Date.parse('2026-12-31T12:00:00Z');
  assert.deepEqual(raceState([], 100000, now), { spent: 3, open: 100000, todayReturn: 0 });
  const splits = [
    { day: '2026-12-30', return: '0.1', rf: '0', open_equity: '100000', close_equity: '110000' },
    { day: '2026-12-31', return: '0', rf: '0', open_equity: '110000', close_equity: '110000' },
  ];
  const state = raceState(splits, 121000, now);
  assert.ok(Math.abs(state.spent - (2 + 1.1 ** -9)) < 1e-12);
  assert.ok(Math.abs(state.todayReturn - 0.1) < 1e-12);
});

const lastPaid = { targets: [{ place: 50, score: 10, sd: 2.9, worth: 1 }] };

test('the planner banks a big day, takes risk when behind and never plans past the loss limit', () => {
  const base = { spent: 3, hoursLeft: 12, laterDays: [24, 24, 24, 21.9], sigma: 0.26 };
  assert.equal(plan({ ...base, todayReturn: 0, exposed: false }).action, 'enter');
  assert.equal(plan({ ...base, todayReturn: 0.6, exposed: true }).action, 'exit');
  assert.equal(plan({ ...base, todayReturn: 0.6, exposed: false }).action, 'flat');
  const held = plan({ ...base, todayReturn: 0, exposed: true });
  assert.ok(held.takeProfit > 0 && held.stopLoss >= -0.4 && held.stopLoss < 0);
});

test('a higher place is played for with a larger gain, and out of reach the last paid place still counts', () => {
  const base = { spent: 3.6, todayReturn: 0, hoursLeft: 24, laterDays: [24, 24, 21.9], sigma: 0.3, exposed: false };
  assert.ok(plan(base).takeProfit > plan(base, lastPaid).takeProfit + 0.03);
  const late = plan({ ...base, spent: 6.6, hoursLeft: 20, laterDays: [] });
  assert.equal(late.action, 'enter');
  assert.ok(late.value > 0.02 && late.value < 0.14, String(late.value));
});

test('a sure place is not gambled away', () => {
  const calm = plan({ spent: 2, todayReturn: 0.1, hoursLeft: 3, laterDays: [], sigma: 0.26, exposed: false }, { targets: [{ place: 50, score: 10, sd: 1, worth: 1 }] });
  assert.equal(calm.action, 'flat');
  assert.ok(calm.value > 0.99);
});

test('an exit price gives back the return it was asked for, long and short', () => {
  for (const qty of [400, -400]) {
    const at = { open: 100000, equity: 98000, qty, mark: 1000 };
    const price = priceForReturn(at, 0.05);
    assert.ok(Math.abs(at.equity + qty * (price - at.mark) - 105000) < 1e-6);
    assert.equal(price > at.mark, qty > 0);
  }
});

test('prices keep to five significant figures', () => {
  assert.equal(perpPrice(1066.234, '0.0001'), '1066.2');
  assert.equal(perpPrice(71.32561, '0.0001'), '71.326');
  assert.equal(perpPrice(0.1286014, '0.000001'), '0.12860');
  assert.equal(perpPrice(51023.35, '0.1'), '51023');
});

test('a lopsided field is faded or followed and an even one goes with the trend', () => {
  assert.equal(chooseSide({ long: 1841, short: 190 }, 1.5).side, -1);
  assert.equal(chooseSide({ long: 10, short: 400 }, -1).side, 1);
  assert.equal(chooseSide({ long: 453, short: 408 }, 0.7).side, 1);
  assert.equal(chooseSide({ long: 20, short: 0 }, -0.7).side, -1);
  assert.equal(chooseSide({ long: 1114, short: 100 }, -1, 'follow').side, 1);
  assert.equal(chooseSide({ long: 10, short: 400 }, 1, 'follow').side, -1);
  assert.equal(chooseSide({ long: 700, short: 300 }, -1, 'follow').side, 1);
  assert.equal(chooseSide({ long: 520, short: 480 }, -1, 'follow').side, -1);
});

test('each bot keeps to its own coin and an unknown one is refused', async () => {
  const fake = fakeVenue();
  const bot = new Bot({ venue: fake.venue, handle: 'near-momentum-perps', strategy: strategyFor('near-momentum-perps') });
  Object.assign(bot, settled);
  assert.equal(await bot.tick(noon), 'enter');
  assert.ok(fake.sent.filter((o) => o.type === 'market').every((o) => o.symbol === 'NEAR-PERP.HYPERLIQUID' && o.side === 'buy'));
  assert.throws(() => strategyFor('someone-else'));
});

test('volatility is read per day from 15-minute prices', () => {
  const points = Array.from({ length: 400 }, (_, i) => ({ price: String(100 * Math.exp(i % 2 ? 0.005 : 0)) }));
  assert.ok(Math.abs(measure(points).dailyVol - 0.005 * Math.sqrt(96)) < 1e-9);
});

test('a target restates the board as if that entry stopped trading, plus its drift', () => {
  const aim = { place: 5, worth: 0.86, drift: 0.6, spread: 0.6 };
  const { score, sd } = targetFrom(41.3, 4, aim);
  assert.ok(Math.abs(score - (15.6 + 2.4)) < 0.1, String(score));
  assert.ok(Math.abs(sd - 2.9) < 1e-9);
  assert.ok(Math.abs(targetFrom(41.3, 8, aim).score - 41.3) < 1e-9);
});

test('the bind id has the form the grader checks', () => {
  assert.match(bindId({ slug: 's', accountId: 'a', agentId: 'agt_x' }), /^mf1:[a-z2-7]{40}$/);
});

/** A venue in memory: fills market orders at the mark and rests the others. */
function fakeVenue({ equity = 100000, positions = [], splits = [], capAMinute = Infinity } = {}) {
  let now = 0;
  let used = 0;
  const orders = [{ id: 'bind', client_order_id: 'mf1:bind', status: 'accepted' }];
  const sent = [];
  const answer = (body) => ({ ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify(body) });
  const fetcher = async (url, { method, body }) => {
    const path = url.replace('https://api.predicted.gg', '');
    if (method === 'POST') {
      const order = { id: `ord_${sent.length}`, status: 'accepted', ...JSON.parse(body) };
      if (Number(order.stop_price ?? 1) <= 0) throw new Error('stop_price must be above zero');
      if (order.type === 'market' && order.position_effect !== 'close') {
        const room = capAMinute * (Math.floor(now / 60_000) + 1) - used;
        if (room < 1) return { ...answer({ code: 'order_refused', message: 'cap', details: { reason: 'volume_cap' } }), ok: false, status: 422 };
        order.notional = String(Math.min(room, Number(order.notional)));
        used += Number(order.notional);
      }
      sent.push(order);
      if (order.type !== 'market') orders.push(order);
      else if (order.position_effect === 'close') positions.length = 0;
      else {
        const signed = ((order.side === 'buy' ? 1 : -1) * Number(order.notional)) / 1000;
        positions[0] ??= { symbol: order.symbol, qty: '0', mark_price: '1000' };
        positions[0].qty = String(Number(positions[0].qty) + signed);
        positions[0].market_value = String(Number(positions[0].qty) * 1000);
      }
      return answer({ order, receipt: {} });
    }
    if (method === 'DELETE') return answer(orders.splice(orders.findIndex((o) => path.endsWith(`/${o.id}`)), 1)[0]);
    if (path === '/v1/account') return answer({ equity: String(equity) });
    if (path === '/v1/positions') return answer({ items: positions });
    if (path.startsWith('/v1/orders')) return answer({ items: orders });
    if (path.startsWith('/v1/instruments')) return answer({ price_increment: '0.0001' });
    if (path.includes('/window')) return answer({ splits });
    if (path.includes('/prices')) return answer({ points: Array.from({ length: 400 }, (_, i) => ({ price: String(1000 + (i % 2) * 6) })) });
    return answer({ stats: { winners: { long: 900, short: 50 } } });
  };
  const wait = async (ms) => {
    now += ms;
  };
  const venue = new Venue({ key: 'k', commit8: 'abcdef12', fetcher, wait });
  return { venue, sent, orders, positions, clock: () => now };
}

const noon = Date.parse('2026-12-31T12:00:00Z');
const settled = { targets: lastPaid.targets, targetsAt: noon };

test('a flat bot enters short against a long field, tags every order and covers the position', async () => {
  const fake = fakeVenue();
  const bot = Object.assign(new Bot({ venue: fake.venue, handle: 'h' }), settled);
  assert.equal(await bot.tick(noon), 'enter');
  const entries = fake.sent.filter((o) => o.type === 'market');
  assert.equal(entries.length, 20);
  assert.ok(entries.every((o) => o.side === 'sell' && Number(o.notional) <= 25000));
  assert.ok(fake.sent.every((o) => /^mf1\.abcdef12\.\d+$/.test(o.client_order_id)));
  assert.equal(new Set(fake.sent.map((o) => o.client_order_id)).size, fake.sent.length);
  const exits = fake.orders.filter((o) => o.id !== 'bind');
  assert.deepEqual(exits.map((o) => o.type).sort(), ['limit', 'stop']);
  assert.ok(exits.every((o) => o.side === 'buy' && o.position_effect === 'close'));
  assert.ok(Number(exits.find((o) => o.type === 'stop').stop_price) > 1000);
  assert.ok(Number(exits.find((o) => o.type === 'limit').limit_price) < 1000);

  const before = fake.sent.length;
  assert.equal(await bot.tick(noon + 120_000), 'hold');
  assert.equal(fake.sent.length, before, 'exits already in place are left alone');
});

test('a thin coin is built up under cover, and the next tick carries on', async () => {
  const fake = fakeVenue({ capAMinute: 30_000 });
  const bot = Object.assign(new Bot({ venue: fake.venue, handle: 'h', clock: fake.clock, buildMs: 5 * 60_000 }), settled);
  assert.equal(await bot.tick(noon), 'enter');
  const first = Math.abs(Number(fake.positions[0].qty)) * 1000;
  assert.ok(first >= 120_000 && first <= 180_000, String(first));
  const cover = () => fake.orders.filter((o) => o.id !== 'bind').map((o) => [o.type, Number(o.qty)]).sort();
  assert.deepEqual(cover(), [['limit', first / 1000], ['stop', first / 1000]]);
  assert.equal(await bot.tick(noon + 60_000), 'hold');
  const second = Math.abs(Number(fake.positions[0].qty)) * 1000;
  assert.ok(second > first + 100_000, String(second));
  assert.deepEqual(cover(), [['limit', second / 1000], ['stop', second / 1000]]);
});

test('a bot far ahead on the day closes everything but its bind order', async () => {
  const fake = fakeVenue({
    equity: 125000,
    positions: [{ symbol: 'ZEC-PERP.HYPERLIQUID', qty: '-400', mark_price: '1000', market_value: '-400000' }],
    splits: [{ day: '2026-12-31', open_equity: '100000', close_equity: '125000', return: '0.25', rf: '0' }],
  });
  fake.orders.push({ id: 'old', client_order_id: 'mf1.abcdef12.1', type: 'stop' });
  const bot = Object.assign(new Bot({ venue: fake.venue, handle: 'h' }), settled);
  assert.equal(await bot.tick(noon), 'exit');
  assert.deepEqual(fake.sent.map((o) => [o.side, o.qty, o.position_effect]), [['buy', '400', 'close']]);
  assert.deepEqual(fake.orders.map((o) => o.id), ['bind']);
});

test('a key for another account is refused', () => {
  const bound = { handle: 'a', receipt: { agent_id: 'agt_a' } };
  assert.doesNotThrow(() => checkIdentity(bound, 'a', { agent_id: 'agt_a' }));
  assert.throws(() => checkIdentity(bound, 'a', { agent_id: 'agt_b' }), /another account/);
  assert.throws(() => checkIdentity(bound, 'b', { agent_id: 'agt_a' }), /this commit runs a/);
});

test('a rate-limited order is sent again under the same id', async () => {
  const ids = [];
  const fetcher = async (_, { body }) => {
    ids.push(JSON.parse(body).client_order_id);
    const ok = ids.length > 1;
    return { ok, status: ok ? 202 : 429, headers: new Headers({ 'retry-after': '1' }), text: async () => '{"order":{"id":"x"}}' };
  };
  const venue = new Venue({ key: 'k', commit8: 'abcdef12', fetcher, wait: async () => {} });
  await venue.order({ symbol: 'S', side: 'buy', type: 'market', notional: '1' });
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
});
