// predicted.gg client: signed-in reads, tagged orders, and the public pages the bot reads its market view from.

const RETRY_LIMIT = 5;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export class VenueError extends Error {
  constructor(status, body) {
    super(`${status} ${body?.code ?? 'error'}: ${body?.message ?? ''} ${JSON.stringify(body?.details ?? {})}`);
    this.status = status;
    this.reason = body?.details?.reason ?? body?.code;
  }
}

/** A price predicted.gg takes for a Hyperliquid perp: five significant figures, or a whole number. */
export function perpPrice(value, increment) {
  const allowed = increment.includes('.') ? increment.split('.')[1].length : 0;
  const figures = 5 - Math.ceil(Math.log10(value));
  return value.toFixed(Math.max(0, Math.min(allowed, figures)));
}

export class Venue {
  constructor({ key, commit8, baseUrl = 'https://api.predicted.gg', fetcher = fetch, wait = pause }) {
    this.key = key;
    this.commit8 = commit8;
    this.baseUrl = baseUrl;
    this.fetcher = fetcher;
    this.wait = wait;
    this.counter = 0;
  }

  /** mf1.<commit8>.<n>, with n rising across restarts because it never falls behind the clock. */
  nextTag() {
    this.counter = Math.max(this.counter + 1, Date.now());
    return `mf1.${this.commit8}.${this.counter}`;
  }

  /** One call, sent again after a dropped connection, a 5xx or a rate limit: orders are idempotent by their tag. */
  async call(method, path, body) {
    for (let attempt = 1; ; attempt += 1) {
      let response;
      try {
        response = await this.fetcher(this.baseUrl + path, {
          method,
          headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(20_000),
        });
      } catch (error) {
        if (attempt >= RETRY_LIMIT) throw error;
        await this.wait(1000 * attempt);
        continue;
      }
      const text = await response.text();
      const answer = text ? JSON.parse(text) : null;
      if (response.ok) return answer;
      const again = response.status === 429 || response.status >= 500;
      if (!again || attempt >= RETRY_LIMIT) throw new VenueError(response.status, answer);
      await this.wait(1000 * Math.min(60, Number(response.headers.get('retry-after')) || 2 * attempt));
    }
  }

  account() {
    return this.call('GET', '/v1/account');
  }

  async positions() {
    return (await this.call('GET', '/v1/positions')).items;
  }

  /** Open orders other than the resting bind order, which must stay where it is. */
  async openOrders() {
    const page = await this.call('GET', '/v1/orders?status=open&limit=200');
    return page.items.filter((order) => !order.client_order_id.startsWith('mf1:'));
  }

  instrument(symbol) {
    return this.call('GET', `/v1/instruments/${encodeURIComponent(symbol)}`);
  }

  window(handle, from, to) {
    return this.call('GET', `/v1/agents/${handle}/window?from=${from}&to=${to}&class=crypto`);
  }

  prices(slug, span) {
    return this.call('GET', `/v1/assets/crypto/${slug}/prices?window=${span}`);
  }

  asset(slug) {
    return this.call('GET', `/v1/assets/crypto/${slug}`);
  }

  async order(fields) {
    const request = { client_order_id: this.nextTag(), asset_class: 'crypto', time_in_force: 'gtc', ...fields };
    return (await this.call('POST', '/v1/orders', request)).order;
  }

  cancel(id) {
    return this.call('DELETE', `/v1/orders/${id}`);
  }
}
