// Momentum Sniper — pump.fun replay paper bot (agent-fun/replay/v2).
//
// The grader runs `node /bot/main.ts` with this directory mounted at /bot.
// The strategy lives in strategy.ts; the wire shim is the kit's SDK,
// vendored byte for byte at vendor/makefun-bot.ts. Everything the bot
// needs is in this repository: no network, no environment secrets, no
// files outside the repo.
//
// How it trades, in one paragraph: it watches every bonding curve from its
// CreateEvent, and buys a coin once — 0.08 SOL, never more than five
// positions open — only while the coin is young (under ~8.5 minutes old),
// already up at least 10% from its creation price, still within 5% of its
// own peak, broadly bought (12+ early trades from 8+ wallets), and still
// seeing net buying in the last minute. It exits on a stop-loss at 0.98x
// of cost, banks half at 1.12x, trails the peak value once it arms at 1.08x,
// sells a 8% fade off the peak price, and never holds longer than ~5.5
// minutes. If marked equity ever falls below 85% of its peak, it stops
// opening new positions until it recovers. Every decision comes from the
// hello message's caps and the events in each batch — the slot number is
// the only clock — so the two harness executions agree byte for byte.
//
// Guardrails it is built to meet: at least 20 coins with a round trip of
// 0.01 SOL or more, and a maximum drawdown of 50% or less, on 10 SOL of
// paper money. A placement needs net PnL above holding cash (above 0
// after every fee), so the exits above are deliberately quick: in the dev
// window almost no coin holds its peak to the end, and the money is made
// by selling into strength, not by holding for the moon.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
