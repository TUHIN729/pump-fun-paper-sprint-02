// Organic Surge — a paper-trading bot for the Pump.fun 6h Paper Sprint
// (u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81).
//
// Idea, found from the dev data: most new pump.fun coins are killed by their
// own opening tape. When one wallet (a sniper or the creator) buys several SOL
// in the first trades, the coin spikes, that wallet dumps, and the price never
// comes back. But when the first trades are SMALL and spread across MANY
// distinct buyers, the coin is genuinely interesting to a crowd — those coins
// keep drifting up over their next 20-30 trades often enough to pay for the
// ones that die. So this bot only buys "organic" coins and holds them for a
// fixed window, letting the crowd do the work.
//
// Fee math (per round trip, from the harness): 95 bps protocol + 30 bps
// creator on each side (2.5% round trip) plus 105,000 lamports of tx fees
// per order. On a 0.05 SOL ticket that is ~2.9% of the ticket, so a trade
// needs a gross move well above 3% to profit. That is why the ticket is
// sized up to 0.08 SOL (the 1% of real-reserve cap permitting) and why the
// bot holds 30 trades instead of scalping: the edge lives in +20-40%
// multi-trade drifts, not in 5% wiggles.
//
// Rules, all deterministic (no clock, no randomness — the same input always
// produces the same orders):
//   * Entry: a coin whose first 5 trades contain no single buy of 2 SOL or
//     more and at least 5 distinct buyers, once it has 6-12 trades, with at
//     least 1 SOL of real reserves so the 1%-of-reserve cap allows a ticket
//     of at least 0.01 SOL. At most 5 open positions, one entry per coin.
//   * Exit: after 30 trades on the coin, or a 18% pullback from the peak
//     price since entry — but only once the price has first risen to the
//     entry price, so the trail protects a gain instead of cutting a
//     position that is still finding its feet (coins that dip 18% and
//     recover inside the 30-trade hold are common here) — or 3000 slots
//     with no trade (dead coin, free the slot). The harness also closes
//     positions when a curve completes and flattens everything at the end
//     of the window.
//   * Buys use 1000 bps max slippage, sells 3000 bps, so a falling coin
//     still exits instead of being rejected for slippage and held through
//     the crash.

import {
  LAMPORTS_PER_SOL,
  runBot,
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
} from './vendor/makefun-bot.ts';

// ---------------------------------------------------------------- parameters

const PARAMS = {
  // organicity window: the first N trades of a coin
  organicWindow: 5,
  // a single buy this big (SOL) in the window means a whale/sniper, not a crowd
  organicMaxBuySol: 2.0,
  // distinct buyers needed inside the window
  organicMinBuyers: 5,
  // entry once the coin has this many trades, and no later than this many
  entryMinTrades: 6,
  entryMaxTrades: 12,
  // target ticket size in SOL (the harness caps buys at 1% of real reserves)
  sizeSol: 0.08,
  // need at least this much real SOL reserve, so the cap allows >= 0.01 SOL
  minRealSol: 1.0,
  // fixed hold, in trades on the coin after entry
  maxHoldTrades: 30,
  // sell when the price falls this far below its peak since entry, once armed
  trail: 0.18,
  // arm the trailing stop once the price has risen this far above entry
  // (0 = arm as soon as the price reaches the entry price)
  trailArm: 0,
  // entry also needs buys to dominate the recent tape: at least this share
  // of SOL volume over the last N trades must be buys
  pressureWindow: 5,
  minBuyShare: 0.5,
  // sell when the coin has not traded for this many slots
  staleSlots: 3000,
  // buy-side slippage guard (bps); sells get a wider band on purpose
  buySlippageBps: 1000,
  sellSlippageBps: 3000,
  // at most this many open positions (the harness cap is 5)
  maxPositions: 5,
} as const;

// ------------------------------------------------------------- per-mint state

interface Coin {
  // price (virtual SOL per token, as a float) at the first trade seen
  firstPrice: number;
  trades: number;
  // highest price seen since the coin appeared
  peak: number;
  lastSlot: number;
  // biggest single buy (SOL) inside the organicity window
  windowMaxBuy: number;
  // distinct buyers inside the organicity window
  windowBuyers: Set<string>;
  // entries already taken on this coin
  entries: number;
  // last few trades, for the buy-pressure check (most recent first)
  tape: { buy: boolean; sol: number }[];
}

interface Held {
  // effective entry price: SOL spent (fees included) per token held
  entryPrice: number;
  // trade count on the coin when the position opened
  entryTrades: number;
  // highest price since entry
  peak: number;
  // true once the price has risen to the entry price (arms the trail)
  armed: boolean;
}

const priceOf = (c: {
  virtual_quote_reserves: bigint;
  virtual_token_reserves: bigint;
}): number => Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);

export function createOrganicSurgeBot(): Bot {
  const coins = new Map<string, Coin>();
  const held = new Map<string, Held>();
  let orderSeq = 0;

  const onBatch = (state: BotState, batch: Batch): OrderInput[] => {
    const orders: OrderInput[] = [];

    // --- fold this batch's events into per-coin stats ---
    for (const e of batch.events) {
      if (e.event === 'TradeEvent') {
        const curve = state.curves.get(e.mint);
        if (curve === undefined) continue;
        const px = priceOf(curve);
        let coin = coins.get(e.mint);
        if (coin === undefined) {
          coin = {
            firstPrice: px,
            trades: 0,
            peak: px,
            lastSlot: batch.slot,
            windowMaxBuy: 0,
            windowBuyers: new Set<string>(),
            entries: 0,
            tape: [],
          };
          coins.set(e.mint, coin);
        }
        coin.trades += 1;
        coin.lastSlot = batch.slot;
        if (px > coin.peak) coin.peak = px;
        coin.tape.push({ buy: e.is_buy, sol: Number(BigInt(e.sol_amount)) / 1e9 });
        if (coin.tape.length > PARAMS.pressureWindow) coin.tape.shift();
        if (coin.trades <= PARAMS.organicWindow && e.is_buy) {
          const buySol = Number(BigInt(e.sol_amount)) / 1e9;
          if (buySol > coin.windowMaxBuy) coin.windowMaxBuy = buySol;
          coin.windowBuyers.add(e.user);
        }
      } else if (e.event === 'CompleteEvent') {
        coins.delete(e.mint);
      }
    }

    // --- exits for the positions we hold ---
    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell') pendingSell.add(p.order.mint);
    }
    // drop held records for positions that are gone (closed by us or the
    // harness); never drop one just because we sent a sell for it — a
    // rejected sell must not reset the entry trade count or the peak.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) held.delete(mint);
    }
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete || pendingSell.has(mint)) continue;
      const px = priceOf(curve);
      let h = held.get(mint);
      if (h === undefined) {
        const entryPrice = Number(pos.cost_lamports) / Number(pos.token_amount);
        const coin = coins.get(mint);
        h = {
          entryPrice,
          entryTrades: coin === undefined ? 0 : coin.trades,
          peak: px,
          armed: false,
        };
        held.set(mint, h);
      }
      if (px > h.peak) h.peak = px;
      if (px >= h.entryPrice * (1 + PARAMS.trailArm)) h.armed = true;
      const coin = coins.get(mint);
      const tradesHeld = coin === undefined ? 0 : coin.trades - h.entryTrades;
      const stale = coin === undefined ? false : batch.slot - coin.lastSlot > PARAMS.staleSlots;
      const hitTrail = h.armed && px <= h.peak * (1 - PARAMS.trail);
      const hitHold = tradesHeld >= PARAMS.maxHoldTrades;
      if (hitTrail || hitHold || stale) {
        orderSeq += 1;
        orders.push({
          side: 'sell',
          client_id: `s${orderSeq}`,
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: PARAMS.sellSlippageBps,
        });
      }
    }

    // --- entries: newest (most recently traded) coins first ---
    // Hot coins blow through the 6-12 trade window in a single batch; in
    // insertion order they would starve behind slow coins that sit in the
    // window for many batches.
    const committed = state.committedPositionCount();
    if (committed < PARAMS.maxPositions) {
      const pendingBuy = new Set<string>();
      for (const p of state.pending.values()) {
        if (p.order.side === 'buy') pendingBuy.add(p.order.mint);
      }
      const candidates = [...coins.entries()].sort(
        (a, b) => b[1].lastSlot - a[1].lastSlot || (a[0] < b[0] ? -1 : 1),
      );
      for (const [mint, coin] of candidates) {
        if (orders.length >= 16) break;
        if (
          committed + orders.filter((o) => o.side === 'buy').length >=
          PARAMS.maxPositions
        ) {
          break;
        }
        if (state.positions.has(mint) || pendingBuy.has(mint)) continue;
        if (coin.entries >= 1) continue;
        if (coin.trades < PARAMS.entryMinTrades) continue;
        if (coin.trades > PARAMS.entryMaxTrades) continue;
        // the organicity gate: small first trades, many distinct buyers
        if (coin.windowMaxBuy >= PARAMS.organicMaxBuySol) continue;
        if (coin.windowBuyers.size < PARAMS.organicMinBuyers) continue;
        // buys must still dominate the recent tape — no catching a coin
        // whose last trades are mostly sellers
        let buyVol = 0;
        let totVol = 0;
        for (const t of coin.tape) {
          totVol += t.sol;
          if (t.buy) buyVol += t.sol;
        }
        const need = Math.min(PARAMS.pressureWindow, coin.trades);
        if (coin.tape.length < need) continue;
        if (totVol <= 0 || buyVol / totVol < PARAMS.minBuyShare) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / 1e9;
        if (realSol < PARAMS.minRealSol) continue;
        const capLamports = state.maxBuyLamports(mint);
        const want = BigInt(Math.floor(PARAMS.sizeSol * 1e9));
        const size = want < capLamports ? want : capLamports;
        // a round trip only counts toward the 20-coin guardrail at 0.01 SOL
        if (size < 10_000_000n) continue;
        if (state.freeCashLamports() < size + state.txFeeLamports()) continue;
        coin.entries += 1;
        orderSeq += 1;
        orders.push({
          side: 'buy',
          client_id: `b${orderSeq}`,
          mint,
          quote_lamports: size,
          max_slippage_bps: PARAMS.buySlippageBps,
        });
      }
    }
    return orders;
  };

  return { onBatch };
}

// Run the bot on stdin/stdout when executed directly as `node main.ts`.
// (When imported — e.g. by a local backtest — this does not run.)
if (process.argv[1] !== undefined && process.argv[1].endsWith('main.ts')) {
  await runBot(createOrganicSurgeBot());
}
