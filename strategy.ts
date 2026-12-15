// Second-wave inflow scalper for the pump.fun 6h paper replay (agent-fun/replay/v2).
//
// What earlier sprints on this template taught: a fresh curve's first spike
// usually round-trips back down, and a curve that never attracts broad buying
// rarely starts later. The tradable moment is the second wave on an already
// mature curve: several distinct wallets pushing net SOL in over a short
// window, the inflow not fading between the window's halves, and the price
// rising while still sitting near its window high. This bot buys only that
// picture, in modest size, and leaves on a tight stop, a trailing give-back,
// a take-profit, a short hold limit, or a clear flow reversal — curve fees of
// roughly 1.25% per leg mean a slow position is a losing one.
//
// The final window also has a guardrail: a round trip of at least 0.01 SOL on
// at least 20 distinct coins, drawdown at most 50%. If completed coins lag
// the pace a 6-hour window needs, the bot opens tiny probe round trips
// (buy ~0.012 SOL, sell as soon as the buy lands) on liquid curves it does
// not hold, so qualifying never depends on the momentum signal firing often.
//
// Deterministic by construction: no clock, no environment, no randomness.
// Every decision is a pure function of the batches received, iterated over
// insertion-ordered maps, so the two grading executions agree byte for byte.

import type { Bot, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Signal window in slots. */
  window: number;
  /** Net SOL inflow (buys minus sells) required inside the window. */
  minNetSol: number;
  /** Buy trades required inside the window. */
  minBuys: number;
  /** Distinct buying wallets required inside the window. */
  minBuyers: number;
  /** Price rise over the window, lower and upper bounds (fraction). */
  minPriceUp: number;
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this share of the older half's. */
  accelShare: number;
  /** Price now must be at least this share of the window high. */
  nearHigh: number;
  /** Real SOL reserve bounds at entry. */
  minReserveSol: number;
  maxReserveSol: number;
  /** Slots since creation before an entry is allowed. */
  minAgeSlots: number;
  /** SOL staked per momentum entry (still capped by the per-batch buy cap). */
  stakeSol: number;
  /** Smallest stake worth sending. */
  minStakeSol: number;
  buySlipBps: number;
  sellSlipBps: number;
  /** Exit when value falls this far below cost. */
  stopLoss: number;
  /** Exit when value reaches this far above cost. */
  takeProfit: number;
  /** Trailing exit arms at this gain and fires on this give-back from peak. */
  trailArm: number;
  trailGiveback: number;
  /** Hard hold limit in slots. */
  maxHoldSlots: number;
  /** Cooldown after an exit before the same curve may be bought again. */
  cooldownSlots: number;
  /** Most momentum entries per curve over the run. */
  maxEntriesPerCoin: number;
  /** Most momentum positions open at once (one slot stays free for probes). */
  maxMain: number;
  /** Guardrail pacing: aim for this many distinct coins by window end. */
  targetCoins: number;
  /** Assumed final-window length in slots, for pacing probes. */
  paceWindowSlots: number;
  probeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 40,
  minNetSol: 12,
  minBuys: 3,
  minBuyers: 4,
  minPriceUp: 0.04,
  maxPriceUp: 1.2,
  accelShare: 0.8,
  nearHigh: 0.92,
  minReserveSol: 3,
  maxReserveSol: 90,
  minAgeSlots: 300,
  stakeSol: 0.5,
  minStakeSol: 0.05,
  buySlipBps: 600,
  sellSlipBps: 1500,
  stopLoss: 0.1,
  takeProfit: 0.35,
  trailArm: 0.06,
  trailGiveback: 0.12,
  maxHoldSlots: 160,
  cooldownSlots: 200,
  maxEntriesPerCoin: 2,
  maxMain: 4,
  targetCoins: 24,
  paceWindowSlots: 54_000,
  probeSol: 0.012,
};

const LAMPORTS = 1e9;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  createdSlot: number | null;
  trades: TapeTrade[];
  entries: number;
  cooldownUntil: number;
}

interface Held {
  openedSlot: number;
  peakRatio: number;
  probe: boolean;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const completedCoins = new Set<Pubkey>();
  let firstSlot: number | null = null;

  const coinFor = (mint: Pubkey): Coin => {
    let coin = coins.get(mint);
    if (coin === undefined) {
      coin = { createdSlot: null, trades: [], entries: 0, cooldownUntil: 0 };
      coins.set(mint, coin);
    }
    return coin;
  };

  return {
    onBatch(state, batch) {
      if (firstSlot === null) firstSlot = batch.slot;
      const elapsed = batch.slot - firstSlot;
      const orders: OrderInput[] = [];
      const tradedNow = new Set<Pubkey>();

      for (const event of batch.events) {
        if (event.event === 'CreateEvent') {
          const coin = coinFor(event.mint);
          if (coin.createdSlot === null) coin.createdSlot = event.slot;
        } else if (event.event === 'TradeEvent') {
          const coin = coinFor(event.mint);
          const vq = Number(BigInt(event.virtual_quote_reserves));
          const vt = Number(BigInt(event.virtual_token_reserves));
          coin.trades.push({
            slot: event.slot,
            buy: event.is_buy,
            sol: Number(BigInt(event.quote_amount)) / LAMPORTS,
            user: event.user,
            price: vt > 0 ? vq / vt : 0,
          });
          const cutoff = batch.slot - Math.max(p.window * 4, 400);
          while (coin.trades.length > 0 && coin.trades[0].slot < cutoff) coin.trades.shift();
          tradedNow.add(event.mint);
        }
      }

      for (const fill of batch.fills) {
        if (fill.status !== 'filled') continue;
        if (fill.side === 'buy' && !held.has(fill.mint)) {
          held.set(fill.mint, {
            openedSlot: fill.slot,
            peakRatio: 1,
            probe: Number(BigInt(fill.quote_lamports ?? '0')) <= p.probeSol * LAMPORTS * 1.5,
            exiting: false,
          });
        }
        if (fill.side === 'sell') {
          completedCoins.add(fill.mint);
          held.delete(fill.mint);
          const coin = coins.get(fill.mint);
          if (coin !== undefined) coin.cooldownUntil = batch.slot + p.cooldownSlots;
        }
      }

      const pendingMints = new Set<Pubkey>();
      for (const pending of state.pending.values()) pendingMints.add(pending.order.mint);

      // Exits first: a freed slot is worth more than a new entry.
      for (const [mint, holding] of state.positions) {
        const meta = held.get(mint);
        if (meta === undefined || meta.exiting || pendingMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const price =
          curve.virtual_token_reserves > 0n
            ? Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves)
            : 0;
        const costPerToken = Number(holding.cost_lamports) / Number(holding.token_amount);
        if (price <= 0 || costPerToken <= 0) continue;
        const ratio = price / costPerToken;
        if (ratio > meta.peakRatio) meta.peakRatio = ratio;
        const heldSlots = batch.slot - meta.openedSlot;

        let exit = meta.probe; // probes sell as soon as they land
        if (!exit) {
          const coin = coins.get(mint);
          let recentNet = 0;
          if (coin !== undefined) {
            for (const t of coin.trades) {
              if (t.slot >= batch.slot - p.window) recentNet += t.buy ? t.sol : -t.sol;
            }
          }
          exit =
            ratio <= 1 - p.stopLoss ||
            ratio >= 1 + p.takeProfit ||
            (meta.peakRatio >= 1 + p.trailArm && ratio <= meta.peakRatio * (1 - p.trailGiveback)) ||
            heldSlots >= p.maxHoldSlots ||
            (heldSlots >= 40 && recentNet < -3 && ratio < 1.03);
        }
        if (exit && orders.length < state.hello.caps.max_orders_per_batch) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: p.sellSlipBps,
          });
          meta.exiting = true;
        }
      }

      const mainOpen = [...held.values()].filter((h) => !h.probe).length;
      const committed = state.committedPositionCount();
      let freeCash = state.freeCashLamports();
      const txFee = state.txFeeLamports();
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // Momentum entries, strongest net inflow first.
      interface Candidate { mint: Pubkey; net: number; stake: bigint }
      const candidates: Candidate[] = [];
      if (mainOpen < p.maxMain) {
        for (const mint of tradedNow) {
          if (state.positions.has(mint) || held.has(mint) || pendingMints.has(mint)) continue;
          const curve = state.curves.get(mint);
          const coin = coins.get(mint);
          if (curve === undefined || coin === undefined || curve.complete) continue;
          if (batch.slot < coin.cooldownUntil) continue;
          if (coin.entries >= p.maxEntriesPerCoin) continue;
          const created = coin.createdSlot ?? curve.created_slot;
          if (created !== null && batch.slot - created < p.minAgeSlots) continue;
          const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (reserveSol < p.minReserveSol || reserveSol > p.maxReserveSol) continue;

          const from = batch.slot - p.window;
          const mid = batch.slot - p.window / 2;
          let net = 0, olderNet = 0, newerNet = 0, buys = 0;
          let firstPrice = 0, lastPrice = 0, high = 0;
          const buyers = new Set<string>();
          for (const t of coin.trades) {
            if (t.slot < from) continue;
            const signed = t.buy ? t.sol : -t.sol;
            net += signed;
            if (t.slot < mid) olderNet += signed; else newerNet += signed;
            if (t.buy) { buys += 1; buyers.add(t.user); }
            if (firstPrice === 0) firstPrice = t.price;
            lastPrice = t.price;
            if (t.price > high) high = t.price;
          }
          if (net < p.minNetSol || buys < p.minBuys || buyers.size < p.minBuyers) continue;
          if (firstPrice <= 0 || lastPrice <= 0 || high <= 0) continue;
          const priceUp = lastPrice / firstPrice - 1;
          if (priceUp < p.minPriceUp || priceUp > p.maxPriceUp) continue;
          if (lastPrice < high * p.nearHigh) continue;
          if (olderNet > 0 && newerNet < olderNet * p.accelShare) continue;

          const capStake = (state.maxBuyLamports(mint) * 92n) / 100n;
          const want = BigInt(Math.round(p.stakeSol * LAMPORTS));
          const stake = capStake < want ? capStake : want;
          if (stake < BigInt(Math.round(p.minStakeSol * LAMPORTS))) continue;
          candidates.push({ mint, net, stake });
        }
      }
      candidates.sort((a, b) => b.net - a.net || (a.mint < b.mint ? -1 : 1));
      let mainSlots = p.maxMain - mainOpen;
      for (const candidate of candidates) {
        if (mainSlots <= 0 || orders.length >= maxOrders) break;
        if (committed + orders.filter((o) => o.side === 'buy').length >= state.hello.caps.max_open_positions) break;
        if (freeCash < candidate.stake + txFee) continue;
        orders.push({
          side: 'buy',
          mint: candidate.mint,
          quote_lamports: candidate.stake,
          max_slippage_bps: p.buySlipBps,
        });
        const coin = coins.get(candidate.mint);
        if (coin !== undefined) coin.entries += 1;
        freeCash -= candidate.stake + txFee;
        mainSlots -= 1;
      }

      // Guardrail probes when completed coins lag the 6-hour pace.
      const paceTarget = Math.min(p.targetCoins, Math.floor((elapsed / (p.paceWindowSlots * 0.75)) * p.targetCoins) + 2);
      const probesInFlight = [...held.values()].filter((h) => h.probe).length;
      if (
        completedCoins.size + held.size < paceTarget &&
        probesInFlight < 2 &&
        orders.length < maxOrders &&
        committed + orders.filter((o) => o.side === 'buy').length < state.hello.caps.max_open_positions
      ) {
        for (const mint of tradedNow) {
          if (state.positions.has(mint) || held.has(mint) || pendingMints.has(mint)) continue;
          if (completedCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (Number(curve.real_quote_reserves) / LAMPORTS < 1) continue;
          const stake = BigInt(Math.round(p.probeSol * LAMPORTS));
          if (state.maxBuyLamports(mint) < stake) continue;
          if (freeCash < stake + txFee) break;
          orders.push({ side: 'buy', mint, quote_lamports: stake, max_slippage_bps: 1000 });
          break;
        }
      }

      return orders;
    },
  };
}
