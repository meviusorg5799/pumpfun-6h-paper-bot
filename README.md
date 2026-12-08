[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/meviusorg5799/pumpfun-6h-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/meviusorg5799/pumpfun-6h-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

# pumpfun-6h-paper-bot

Entry for [Pump.fun 6H Paper Bot Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) on make.fun — a deterministic paper-trading bot for pump.fun tokens on Solana, scored by net PnL on a 6-hour replay of pump.fun chain activity. Paper money only; no real funds traded, ever.

## Strategy: two-tier rider

**Tier R — fast-accumulation rider (where the money is).** In the dev window, the coins that completed the bonding curve at 14.7x announced themselves early: 20+ SOL of real reserves within their first few slots (half of them completers at ≥20 SOL, 28 of 28 at ≥50 SOL). Tier R buys a coin as it crosses 20 SOL while still ≤3x from its create price, pyramids one add on a +5% step, and rides with a 30% hard stop and a trailing stop, letting the replay close the position at completion.

**Tier S — selective young-launch sniper (guardrail filler).** The run must round-trip ≥0.01 SOL on ≥20 coins, and the final window is only 6h, so Tier S takes the quietest organic-looking young launches (1–2 distinct early buyers, creator buy ≤0.5 SOL, no creator sell, tight 3% buy slippage) in small size (0.02 SOL) with a fast +15% take-profit / −20% stop / 10-slot hold.

Everything is a pure function of the batches the harness sends: no clock, no randomness, no I/O, no network — the two graded executions produce byte-identical action logs. All money math is bigint lamports.

## Dev-window result (local backtest, kit's `tools/sim.ts` port)

- Net PnL: **−0.075 SOL** on 10 SOL capital (return −0.75%)
- 92 coins, 198 fills, max drawdown 5.7%
- Best coin: +0.414 SOL (a curve completer ridden to the top)

## Run it

Requires Node 22.18+ (the grader runs Node 22.23.4; `node main.ts` works as-is, TypeScript stripped by Node).

```sh
node main.ts  # speaks agent-fun/replay/v2 on stdin/stdout
```

Grade locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process
```

## License

MIT — see [LICENSE](LICENSE).
