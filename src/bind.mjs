// Tie a predicted.gg bot to a make.fun account: rest one $1 bid on BTC-USD, which can never fill, whose order id is a
// hash of both accounts, and keep the venue's signed receipt for it in PREDICTED.json.
//   CT_API_KEY, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE, MAKEFUN_ACCOUNT_ID
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Venue } from './venue.mjs';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export function base32(bytes) {
  const bits = [...bytes].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{1,5}/g).map((five) => ALPHABET[parseInt(five.padEnd(5, '0'), 2)]).join('');
}

export function bindId({ slug, accountId, agentId }) {
  const text = ['makefun predicted bind v1', slug, accountId, agentId].join('\n');
  return `mf1:${base32(createHash('sha256').update(text).digest()).slice(0, 40)}`;
}

async function main() {
  const { CT_API_KEY: key, PREDICTED_AGENT_ID: agentId, PREDICTED_AGENT_HANDLE: handle, MAKEFUN_ACCOUNT_ID: accountId } = process.env;
  if (!key || !agentId || !handle || !accountId) throw new Error('set the four variables named at the top of src/bind.mjs');
  const venue = new Venue({ key, commit8: '' });
  const accepted = await venue.call('POST', '/v1/orders', {
    client_order_id: bindId({ slug: 'predicted-crypto-week-02', accountId, agentId }),
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  });
  if (!accepted.receipt?.signature) throw new Error('the venue sent no signed receipt');
  writeFileSync('PREDICTED.json', `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`bound ${handle}: order ${accepted.order.id} is ${accepted.order.status}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
