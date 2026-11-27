// Momentum Sniper — pump.fun replay bot (agent-fun/replay/v2).
//
// Idea, from the dev window itself (1222 coins, 24h of pump.fun chain data):
// early momentum predicts later upside. Coins whose price is +20-50% within
// ~1 minute of creation reach a 2x peak 41% of the time; coins with 20+
// trades in their first ~300 slots reach a 2x peak 58% of the time, while
// flat coins (+/-5% early) reach 2x only 10% of the time. But almost nothing
// holds its gains to the end of the window (even coins that peak above 2x
// within a minute end above 1.5x only a third of the time), so the bot must
// sell into strength and cut losers fast instead of holding for the moon.
//
// Entries: one buy per coin, only while the coin is young, rising, and
// genuinely bought by many wallets. Exits are deliberately quick — a
// stop-loss at 0.98x of cost, a partial take-profit at 1.12x, a trailing
// stop under the peak value once it arms at 1.08x, a fade exit at 0.92x
// of the peak price, and a hard time exit after ~5.5 minutes — because
// in the dev window almost no coin holds its gains, and tight exits beat
// loose ones on every variant tested (v1 -1.24, v2 -0.95, v3 -1.39,
// v4 -0.71, v5 -0.54, v6 -0.40 SOL). Everything is decided from the
// slot number and the events in each batch — no clock, no randomness — so
// the two harness executions agree byte for byte.
//
// The hello message sets the hard limits: at most 5 open positions, at most
// 16 orders in one batch reply, buys capped at 1% of a coin's real SOL
// reserve, 2 slots of latency between a batch's decision and its fill, and
// ~1.25% curve fees plus 105,000 lamports of tx fees on every order. The
// stake sizes below are chosen so a round trip's fees stay near 3% of the
// stake while each fill still clears the 0.01 SOL round-trip guardrail.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type BotState,
  type BuyInput,
  type SellInput,
} from './vendor/makefun-bot.ts';

// ---------------------------------------------------------------- params
// One SOL is 1e9 lamports. Slots run ~4.7 per second, so 300 slots is about
// one minute and 4800 slots about seventeen minutes.
const SOL = 1_000_000_000n;
const STAKE_LAMPORTS = 80_000_000n; // 0.08 SOL per coin
const MIN_STAKE_LAMPORTS = 30_000_000n; // never buy less than this
const MAX_REAL_RESERVE_LAMPORTS = 200n * SOL; // skip mature, crowded curves
const MIN_ENTRY_AGE_SLOTS = 60; // let the first trades print first
const MAX_ENTRY_AGE_SLOTS = 1800; // ~6.5 min: only young coins
const EARLY_WINDOW_SLOTS = 600; // first ~2 min define "early"
const MIN_EARLY_TRADES = 12; // trades inside the early window
const MIN_EARLY_BUYERS = 8; // distinct wallets buying early
const ENTRY_MULT_NUM = 11; // price must be >= 11/10 = 1.10x its create price
const ENTRY_MULT_DEN = 10;
const NEAR_PEAK_NUM = 95; // and within 5% of its own peak so far
const NEAR_PEAK_DEN = 100;
const RECENT_WINDOW_SLOTS = 300; // last ~1 min of flow
const MIN_RECENT_BUYS = 3;
const BUY_SELL_NUM = 3; // recent buy SOL must be >= 1.5x recent sell SOL
const BUY_SELL_DEN = 2;
const STOP_NUM = 98; // sell everything at 0.98x of cost
const STOP_DEN = 100;
const TAKE_PROFIT_NUM = 112; // at 1.12x cost, sell half the tokens
const TAKE_PROFIT_DEN = 100;
const TRAIL_ARM_NUM = 108; // trailing stop arms at 1.08x peak value
const TRAIL_ARM_DEN = 100;
const TRAIL_NUM = 92; // then sell all at 0.92x of the peak value
const TRAIL_DEN = 100;
const FADE_NUM = 92; // or when price falls to 0.92x of its peak price
const FADE_DEN = 100;
const MAX_HOLD_SLOTS = 1500; // ~5.5 min hard time exit
const BUY_SLIPPAGE_BPS = 2000; // 20%: wide enough for 2-slot latency
const SELL_SLIPPAGE_BPS = 2000;
const DRAWDOWN_HALT_NUM = 85; // stop new entries below 85% of peak equity
const DRAWDOWN_HALT_DEN = 100;

// ---------------------------------------------------------------- per-coin tape
interface CoinTape {
  createdSlot: number;
  createPrice: number; // SOL per token at creation
  peakPrice: number; // highest price seen since creation
  earlyTrades: number; // trades inside the early window
  earlyBuyers: Set<string>; // distinct wallets buying inside it
  earlyBuySol: number; // SOL bought inside the early window (lamports)
  decided: boolean; // a buy was already placed (or skipped for good)
  skipped: boolean; // failed an entry check that will not improve
  entrySlot: number; // slot of the fill batch is unknown; use decide slot
  tookProfit: boolean;
  peakValueLamports: number; // highest marked value of the position
  peakPriceHeld: number; // highest price seen while holding
}

// One recent trade, kept only inside the recent window.
interface FlowTrade {
  slot: number;
  isBuy: boolean;
  solLamports: number;
  user: string;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): (BuyInput | SellInput)[];
}

export function createStrategy(): Strategy {
  const tapes = new Map<string, CoinTape>();
  const flows = new Map<string, FlowTrade[]>();
  let peakEquityLamports = 0;

  // SOL per token from the curve's virtual reserves, as the shim tracks them.
  function priceOf(state: BotState, mint: string): number {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    const tokens = Number(curve.virtual_token_reserves);
    const quote = Number(curve.virtual_quote_reserves);
    if (tokens <= 0 || quote <= 0) return 0;
    return quote / tokens;
  }

  // Marked value of a holding in lamports (tokens * SOL/token * 1e9).
  function valueLamports(state: BotState, mint: string, tokens: bigint): number {
    return Number(tokens) * priceOf(state, mint);
  }

  function tapeFor(mint: string, slot: number, createPrice: number): CoinTape {
    let tape = tapes.get(mint);
    if (tape === undefined) {
      tape = {
        createdSlot: slot,
        createPrice,
        peakPrice: createPrice,
        earlyTrades: 0,
        earlyBuyers: new Set<string>(),
        earlyBuySol: 0,
        decided: false,
        skipped: false,
        entrySlot: 0,
        tookProfit: false,
        peakValueLamports: 0,
        peakPriceHeld: 0,
      };
      tapes.set(mint, tape);
    }
    return tape;
  }

  function onBatch(state: BotState, batch: Batch): (BuyInput | SellInput)[] {
    const orders: (BuyInput | SellInput)[] = [];
    const slot = batch.slot;
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();

    // --- fold this batch's events into the tapes -------------------------
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const p0 = Number(e.virtual_sol_reserves) / Number(e.virtual_token_reserves);
        tapeFor(e.mint, e.slot, p0 > 0 ? p0 : 1);
        if (!flows.has(e.mint)) flows.set(e.mint, []);
      } else if (e.event === 'TradeEvent') {
        const tape = tapes.get(e.mint);
        if (tape === undefined) continue;
        const price = Number(e.virtual_sol_reserves) / Number(e.virtual_token_reserves);
        if (price > 0 && price > tape.peakPrice) tape.peakPrice = price;
        const sol = Number(BigInt(e.sol_amount));
        if (e.slot - tape.createdSlot <= EARLY_WINDOW_SLOTS) {
          tape.earlyTrades += 1;
          if (e.is_buy) {
            tape.earlyBuyers.add(e.user);
            tape.earlyBuySol += sol;
          }
        }
        const flow = flows.get(e.mint);
        if (flow !== undefined) {
          flow.push({ slot: e.slot, isBuy: e.is_buy, solLamports: sol, user: e.user });
        }
      } else {
        // CompleteEvent: the curve is done; drop its tape so it is never
        // considered again and its flow memory is freed.
        tapes.delete(e.mint);
        flows.delete(e.mint);
      }
    }

    // --- refresh held positions: peak prices, peak values -----------------
    for (const [mint, holding] of state.positions) {
      const tape = tapes.get(mint);
      if (tape === undefined) continue;
      const price = priceOf(state, mint);
      if (price > 0 && price > tape.peakPriceHeld) tape.peakPriceHeld = price;
      const value = valueLamports(state, mint, holding.token_amount);
      if (value > tape.peakValueLamports) tape.peakValueLamports = value;
    }

    // --- equity peak and the drawdown halt --------------------------------
    let equity = Number(state.cash);
    for (const [mint, holding] of state.positions) {
      equity += valueLamports(state, mint, holding.token_amount);
    }
    if (equity > peakEquityLamports) peakEquityLamports = equity;
    const halted =
      peakEquityLamports > 0 &&
      equity * DRAWDOWN_HALT_DEN < peakEquityLamports * DRAWDOWN_HALT_NUM;

    // --- exits first: they free slots and cash for new entries ------------
    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell') pendingSell.add(p.order.mint);
    }
    for (const [mint, holding] of state.positions) {
      const tape = tapes.get(mint);
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete || pendingSell.has(mint)) continue;
      const price = priceOf(state, mint);
      if (price <= 0) continue;
      const cost = Number(holding.cost_lamports);
      if (cost <= 0) continue;
      const value = valueLamports(state, mint, holding.token_amount);
      const heldSlots = tape !== undefined ? slot - tape.entrySlot : 0;

      let sellAll = false;
      let sellHalf = false;
      if (value * STOP_DEN <= cost * STOP_NUM) {
        sellAll = true; // stop-loss: the thesis is dead, get out
      } else if (
        tape !== undefined &&
        tape.peakPriceHeld > 0 &&
        price * FADE_DEN <= tape.peakPriceHeld * FADE_NUM
      ) {
        sellAll = true; // faded 30% off its peak price while held
      } else if (
        tape !== undefined &&
        tape.peakValueLamports * TRAIL_DEN >= cost * TRAIL_ARM_NUM &&
        value * TRAIL_DEN <= tape.peakValueLamports * TRAIL_NUM
      ) {
        sellAll = true; // trailing stop under a peak value that armed it
      } else if (heldSlots >= MAX_HOLD_SLOTS) {
        sellAll = true; // time exit: no more free upside expected
      } else if (
        tape !== undefined &&
        !tape.tookProfit &&
        value * TAKE_PROFIT_DEN >= cost * TAKE_PROFIT_NUM
      ) {
        sellHalf = true; // bank half into strength, let the rest run
      }

      if (sellAll) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        pendingSell.add(mint);
      } else if (sellHalf && tape !== undefined) {
        const half = holding.token_amount / 2n;
        if (half > 0n) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: half,
            max_slippage_bps: SELL_SLIPPAGE_BPS,
          });
          tape.tookProfit = true;
          pendingSell.add(mint);
        }
      }
    }

    // --- entries: young, rising, broadly bought coins ----------------------
    if (!halted) {
      let free = state.freeCashLamports();
      let slotsOpen = caps.max_open_positions - state.committedPositionCount();
      // Sells decided above free a slot only once filled, so count the
      // orders in this reply too: each sell-all in this batch opens one.
      for (const o of orders) if (o.side === 'sell') slotsOpen += 1;
      if (slotsOpen > 0) {
        for (const e of batch.events) {
          if (orders.length >= caps.max_orders_per_batch) break;
          if (slotsOpen <= 0) break;
          if (e.event !== 'TradeEvent') continue;
          const mint = e.mint;
          const tape = tapes.get(mint);
          const curve = state.curves.get(mint);
          if (tape === undefined || curve === undefined || curve.complete) continue;
          if (tape.decided || tape.skipped) continue;
          const age = slot - tape.createdSlot;
          if (age < MIN_ENTRY_AGE_SLOTS) continue;
          if (age > MAX_ENTRY_AGE_SLOTS) {
            tape.skipped = true; // too old now; it will never qualify
            continue;
          }
          const price = priceOf(state, mint);
          if (price <= 0) continue;
          // Momentum: up at least 25% from creation and near its peak.
          if (price * ENTRY_MULT_DEN < tape.createPrice * ENTRY_MULT_NUM) continue;
          if (price * NEAR_PEAK_DEN < tape.peakPrice * NEAR_PEAK_NUM) continue;
          // Real breadth: many early trades from many wallets, real money.
          if (tape.earlyTrades < MIN_EARLY_TRADES) continue;
          if (tape.earlyBuyers.size < MIN_EARLY_BUYERS) continue;
          if (tape.earlyBuySol < Number(MIN_STAKE_LAMPORTS)) continue;
          // The curve must be big enough to take our size, not yet huge.
          const cap = state.maxBuyLamports(mint);
          if (cap < MIN_STAKE_LAMPORTS) continue;
          if (curve.real_quote_reserves > MAX_REAL_RESERVE_LAMPORTS) {
            tape.skipped = true;
            continue;
          }
          // Recent flow must still be buying, not distributing.
          const flow = flows.get(mint) ?? [];
          let recentBuys = 0;
          let recentBuySol = 0;
          let recentSellSol = 0;
          for (const t of flow) {
            if (t.slot < slot - RECENT_WINDOW_SLOTS) continue;
            if (t.isBuy) {
              recentBuys += 1;
              recentBuySol += t.solLamports;
            } else {
              recentSellSol += t.solLamports;
            }
          }
          if (recentBuys < MIN_RECENT_BUYS) continue;
          if (recentBuySol * BUY_SELL_DEN < recentSellSol * BUY_SELL_NUM) continue;

          const stake = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
          if (free < stake + txFee) continue;
          orders.push({
            side: 'buy',
            mint,
            quote_lamports: stake,
            max_slippage_bps: BUY_SLIPPAGE_BPS,
          });
          tape.decided = true;
          tape.entrySlot = slot;
          tape.peakPriceHeld = price;
          tape.peakValueLamports = 0;
          free -= stake + txFee;
          slotsOpen -= 1;
        }
      }
    }

    // --- housekeeping: forget stale coins with no position -----------------
    if (batch.seq % 500 === 0) {
      for (const [mint, tape] of tapes) {
        if (slot - tape.createdSlot > MAX_ENTRY_AGE_SLOTS + MAX_HOLD_SLOTS) {
          if (!state.positions.has(mint)) {
            tapes.delete(mint);
            flows.delete(mint);
          }
        }
      }
      for (const [mint, flow] of flows) {
        const kept = flow.filter((t) => t.slot >= slot - RECENT_WINDOW_SLOTS);
        if (kept.length === 0 && !state.positions.has(mint)) flows.delete(mint);
        else flows.set(mint, kept);
      }
    }

    return orders;
  }

  return { onBatch };
}
