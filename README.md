# Momentum Sniper — Pump.fun Replay Paper Bot

[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/Kopler12/kopler-pumpfun-replay-bot/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/Kopler12/kopler-pumpfun-replay-bot/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

A paper-trading bot for the [Pump.fun Replay Sprint — Paper Bot, Real Ranking](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) competition on make.fun. It trades 10 SOL of paper money on a replay of pump.fun bonding-curve chain data. Nothing is traded for real.

## Strategy

Built from the dev window itself (1,222 coins over 24 hours): early momentum predicts later upside — coins up 20–50% within a minute of creation reach a 2x peak 41% of the time, while flat coins do so only 10% of the time. But almost no coin holds its gains, so the bot sells into strength instead of holding for the moon.

- **Entry (one buy per coin, 0.08 SOL, max 5 open positions):** coin younger than ~8.5 minutes, price ≥ 1.25x its creation price and within 8% of its peak, 10+ early trades from 6+ distinct wallets, and net buying in the last minute.
- **Exits:** stop-loss at 0.88x cost · bank half at 1.6x · trailing stop under the peak value once it arms at 1.4x · sell on a 30% fade off the peak price · hard time exit after ~17 minutes.
- **Risk:** no new entries while marked equity sits below 85% of its peak. Deterministic — decisions come only from the slot number and each batch's events, so the harness's two executions agree byte for byte.

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts` (Node 22).
- `strategy.ts` — the whole strategy, parameters at the top.
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte.

## License

MIT — see [LICENSE](LICENSE).
