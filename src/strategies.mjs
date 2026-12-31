// The bots this repository runs. They share the planner and differ in what they hold, so that one bad coin or one wrong
// direction does not sink them all. Each trades its own predicted.gg account at its own commit; one is entered.
import { COINS } from './market.mjs';

const STRATEGIES = {
  'hurdle-rate-perps': { coins: COINS, crowd: 'fade' },
  'near-momentum-perps': { coins: ['near'], crowd: 'follow' },
  'uni-contrarian-perps': { coins: ['uni'], crowd: 'fade' },
  'hype-trend-perps': { coins: ['hype'], crowd: 'fade' }, // its field is even, so the 12-hour trend decides
};

export function strategyFor(handle) {
  const strategy = STRATEGIES[handle];
  if (!strategy) throw new Error(`no strategy is set for ${handle}`);
  return strategy;
}
