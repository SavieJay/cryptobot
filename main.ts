// What the race's offline grader runs: hand over the receipt that binds this repository to its predicted.gg bot.
// Trading happens elsewhere, in src/bot.mjs, on a machine with a network.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = resolve(process.env.MAKEFUN_BOT_DIR ?? import.meta.dirname, 'PREDICTED.json');
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const receiptBytes = readFileSync(source);
const bound = JSON.parse(receiptBytes.toString('utf8'));
if (!bound.handle || !bound.receipt?.signature) throw new Error('PREDICTED.json holds no signed receipt');
mkdirSync(outputDir, { recursive: true });
writeFileSync(resolve(outputDir, 'PREDICTED.json'), receiptBytes);
