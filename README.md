# Organic Surge — Pump.fun 6h Paper Sprint

[![make.fun competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/TUHIN729/pump-fun-paper-sprint-02/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/TUHIN729/pump-fun-paper-sprint-02/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A paper-trading bot for the Pump.fun 6h Paper Sprint
(`u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81`). It trades only
**organic** coins: new mints whose first five trades are small and spread
across at least five distinct buyers — no single buy of 2 SOL or more.
A big opening buy is usually a sniper or the creator, and those coins dump;
a crowd of small buyers is the signal that keeps drifting up.

## Strategy

- **Entry** (trades 6–12 on a coin): first-5-trades max single buy < 2 SOL,
  ≥ 5 distinct buyers, buys ≥ 50% of SOL volume over the last 5 trades,
  ≥ 1 SOL of real reserves. Ticket up to 0.08 SOL (capped at 1% of real
  reserves, never below 0.01 SOL). At most 5 open positions, one entry
  per coin, newest coins first.
- **Exit**: after 30 trades, or an 18% pullback from the peak once the
  price has first risen to the entry price (the trail protects a gain, it
  does not cut a position still finding its feet), or 3000 slots without
  a trade. No fixed take-profit or stop-loss.
- **Fees**: 95 bps protocol + 30 bps creator per side (2.5% round trip)
  plus ~105,000 lamports per order — the 0.08 SOL ticket and 30-trade
  hold exist so the gross move dwarfs the fees.

## Local backtest (kit replay, 24h dev window)

- Net PnL: **+0.2792 SOL** (hold-cash baseline: 0 SOL)
- 118 round trips / 118 distinct mints, 42% win rate
- Max drawdown: 1.43%
- Stress splits (coin halves + time quarters): median **+0.1281 SOL**,
  6 of 7 splits positive (one quarter, −0.0707 SOL, loses — the edge is
  regime-dependent)
- Deterministic: two runs produce identical results

## Run

```sh
node main.ts
```

Reads the harness hello/batch stream on stdin, writes orders on stdout.
`vendor/makefun-bot.ts` is the kit's SDK shim, vendored as the kit
instructs. License: MIT.
