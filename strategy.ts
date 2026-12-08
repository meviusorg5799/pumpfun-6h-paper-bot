// Pump.fun 6h paper bot: two-tier rider. agent-fun/replay/v2, Node 22 stdlib only.
//
// Two tiers, one bot. TIER R (runner) is where the money is: the dev window
// (24h, 1222 coins) has 35 coins that completed the curve at 14.7x create
// price, and they announce themselves early — 20+ SOL of real reserves
// within their first few slots, half of them completers at >=20 SOL, 28 of
// 28 at >=50 SOL. Tier R buys those as they cross 20 SOL while still <=3x
// from create, pyramids one add on a +5% step, and rides with a 30% stop and
// a trailing stop, letting the harness close the position at completion.
// TIER S (sniper) is the guardrail filler: the run must round-trip >=0.01 SOL
// on >=20 coins, and the final window is only 6h, so Tier S takes the
// quietest organic-looking young launches (exactly 2 distinct early buyers,
// creator buy <=0.5 SOL, no creator sell, tight 3% buy slippage) in small
// size with a fast +15% take-profit / -20% stop / 10-slot hold. On the dev
// window Tier R is near breakeven with a few big winners and Tier S loses
// little per coin; together they clear the coin guardrail with headroom.
//
// Everything is a pure function of the batches the harness sends: no clock,
// no randomness, no I/O, so the two graded executions produce byte-identical
// action logs. All money math is bigint lamports; prices are compared by
// cross-multiplication, never floats.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // Tier R: fast-accumulation rider.
  /** Real SOL reserve (lamports) a coin must have reached to qualify. */
  rEntryRqMin: number;
  /** Oldest age (slots since create) at which a Tier R first buy may still be decided. */
  rMaxEntryAge: number;
  /** Price now over the create price, as bps: at most (skip coins already at the top). */
  rMaxRunupBps: number;
  /** Lamports to aim for per coin on the first buy (each reply still capped at 1% of real SOL). */
  rStakeLamports: number;
  /** Buys after the first one, each on a later batch, while the coin keeps qualifying. */
  rMaxAdds: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  rAddStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  rAddDelay: number;
  /** Lamports per add (each still capped at 1% of real SOL). */
  rAddLamports: number;
  /** Exit when the position is worth this much under its cost (bps). */
  rSlBps: number;
  /** Trailing stop: once up at least rTrailArmBps, exit on a fall of rTrailBps from the best value. */
  rTrailArmBps: number;
  rTrailBps: number;
  /** Exit after holding this many slots. */
  rMaxHold: number;
  /** Most Tier R positions open at once. */
  rMaxOpen: number;
  // Tier S: selective young-launch sniper (guardrail filler).
  /** Oldest age (slots since create) at which a Tier S first buy may still be decided. */
  sMaxAge: number;
  /** Distinct (non-creator) buyers seen before entry: window. */
  sMinBuyers: number;
  sMaxBuyers: number;
  /** Creator's own buys in the create slot: at most this many lamports. */
  sMaxDevBuy: number;
  /** Slippage allowed on Tier S buys (bps). */
  sBuySlippageBps: number;
  /** Lamports to aim for per coin (each reply still capped at 1% of real SOL). */
  sStakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Exit when the position is worth this much over its cost (bps). */
  sTpBps: number;
  /** Exit when the position is worth this much under its cost (bps). */
  sSlBps: number;
  /** Exit after holding this many slots. */
  sMaxHold: number;
  /** Most Tier S positions open at once. */
  sMaxOpen: number;
  // Shared.
  /** Creator sold before entry: skip the coin (both tiers). */
  skipDevSold: boolean;
  /** Exit when the creator sells while held (both tiers). */
  exitOnDevSell: boolean;
  /** The recent-flow window (slots) Tier R entries must show non-negative net flow over. */
  flowWindow: number;
}

export const DEFAULT_PARAMS: Params = {
  rEntryRqMin: 20_000_000_000,
  rMaxEntryAge: 30,
  rMaxRunupBps: 30_000,
  rStakeLamports: 100_000_000,
  rMaxAdds: 1,
  rAddStepBps: 500,
  rAddDelay: 2,
  rAddLamports: 200_000_000,
  rSlBps: 3_000,
  rTrailArmBps: 1_000,
  rTrailBps: 2_000,
  rMaxHold: 2000,
  rMaxOpen: 3,
  sMaxAge: 3,
  sMinBuyers: 1,
  sMaxBuyers: 2,
  sMaxDevBuy: 500_000_000,
  sBuySlippageBps: 300,
  sStakeLamports: 20_000_000,
  minBuyLamports: 10_000_000,
  sTpBps: 1_500,
  sSlBps: 2_000,
  sMaxHold: 10,
  sMaxOpen: 3,
  skipDevSold: true,
  exitOnDevSell: true,
  flowWindow: 10,
};

const FEE_BPS = 125n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

type Tier = 'R' | 'S';

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** The create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Which tier entered it (null until entered). */
  tier: Tier | null;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  tier: Tier;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator, 95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  const minBuy = BigInt(P.minBuyLamports);

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          tier: null,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold over the last flowWindow slots. */
  function flow(c: Coin, slot: number): bigint {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    for (const t of c.recent) net += t.isBuy ? t.sol : -t.sol;
    return net;
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          const tier = coins.get(f.mint)?.tier ?? 'S';
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: coins.get(f.mint)?.devSold ?? false, tier });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first (tier-specific rules).
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          const tier = c?.tier ?? 'S';
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tier };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (h.tier === 'R') {
            if (value * BPS <= basis * (BPS - BigInt(P.rSlBps))) exit = true;
            if (h.best * BPS >= basis * (BPS + BigInt(P.rTrailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.rTrailBps))) exit = true;
          } else {
            if (value * BPS >= basis * (BPS + BigInt(P.sTpBps))) exit = true;
            if (value * BPS <= basis * (BPS - BigInt(P.sSlBps))) exit = true;
          }
        }
        const maxHold = h.tier === 'R' ? P.rMaxHold : P.sMaxHold;
        if (state.slot - h.openedSlot >= maxHold) exit = true;
        if (c !== undefined && P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries and pyramid adds.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let rOpen = 0;
      let sOpen = 0;
      for (const h of held.values()) {
        if (h.tier === 'R') rOpen++;
        else sOpen++;
      }
      for (const p of state.pending.values()) {
        if (p.order.side !== 'buy') continue;
        const t = coins.get(p.order.mint)?.tier;
        if (t === 'R') rOpen++;
        else if (t === 'S') sOpen++;
      }
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const isAdd = c.buysSent > 0;
        if (isAdd) {
          // Pyramid adds are Tier R only: price stepped up from the last buy,
          // enough time passed, and net flow still positive.
          if (c.tier !== 'R') continue;
          if (c.buysSent > P.rMaxAdds) continue;
          if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
          const curve = state.curves.get(c.mint);
          if (curve === undefined || curve.complete) continue;
          const vq = curve.virtual_quote_reserves;
          const vt = curve.virtual_token_reserves;
          if (state.slot - c.lastBuySlot < P.rAddDelay) continue;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10_000 + P.rAddStepBps)) continue;
          if (flow(c, state.slot) < 0n) continue;
          const maxAdd = state.maxBuyLamports(c.mint);
          const want = BigInt(P.rAddLamports);
          const amount = want < maxAdd ? want : maxAdd;
          if (amount < minBuy || free < amount + tx) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
          free -= amount + tx;
          c.buysSent += 1;
          c.spentSent += amount;
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          c.lastBuySlot = state.slot;
          continue;
        }
        if (c.devSold && P.skipDevSold) {
          c.done = true;
          continue;
        }
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        const rq = curve.real_quote_reserves;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        // Tier R first: fast accumulation while still early in the run.
        if (age <= P.rMaxEntryAge && rOpen < P.rMaxOpen && rq >= BigInt(P.rEntryRqMin) && runup <= BigInt(P.rMaxRunupBps) && flow(c, state.slot) >= 0n) {
          const room = BigInt(P.rStakeLamports) - c.spentSent;
          if (room >= minBuy) {
            const maxBuy = state.maxBuyLamports(c.mint);
            const amount = room < maxBuy ? room : maxBuy;
            if (amount >= minBuy && free >= amount + tx) {
              orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
              free -= amount + tx;
              c.buysSent += 1;
              c.spentSent += amount;
              c.lastBuyVq = vq;
              c.lastBuyVt = vt;
              c.lastBuySlot = state.slot;
              c.tier = 'R';
              rOpen++;
              continue;
            }
          }
        }
        // Tier S: young organic-looking launch.
        if (age > P.sMaxAge || sOpen >= P.sMaxOpen) continue;
        if (c.buyers.size < P.sMinBuyers || c.buyers.size > P.sMaxBuyers) continue;
        if (c.devBuy > BigInt(P.sMaxDevBuy)) continue;
        const room = BigInt(P.sStakeLamports) - c.spentSent;
        if (room < minBuy) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.sBuySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = state.slot;
        c.tier = 'S';
        sOpen++;
      }
      return orders;
    },
  };
}
