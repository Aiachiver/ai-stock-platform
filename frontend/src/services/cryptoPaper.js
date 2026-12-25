// Browser-local, account-scoped simulation. No live orders or stock balance changes.
export const START_CASH_CENTS = 1_000_000;
export const COIN_SCALE = 100_000_000;
export const CRYPTO_SYMBOLS = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "DOGE-USD", "BNB-USD"];
const validSymbol = symbol => CRYPTO_SYMBOLS.includes(symbol);
export const PREDICTION_PROVIDERS = ["Binance Spot", "Yahoo Finance fallback"];
const positive = value => Number.isFinite(value) && value > 0;
const cents = value => Math.round(value * 100);
const money = value => Number.isSafeInteger(value) && value >= 0;

export function newCryptoWallet() {
  return { version: 1, cashCents: START_CASH_CENTS, holdings: {}, spotTrades: [], predictions: [], realizedCents: 0, nextId: 1 };
}

export function walletKey(username) {
  if (!username) throw new Error("Sign in to open your paper wallet.");
  return "tradesight:crypto-paper:v1:" + encodeURIComponent(username);
}

export function readCryptoWallet(storage, key) {
  const raw = storage.getItem(key);
  if (!raw) return newCryptoWallet();
  const wallet = JSON.parse(raw);
  if (wallet?.version !== 1 || !money(wallet.cashCents) ||
      !Number.isSafeInteger(wallet.nextId) || wallet.nextId < 1 ||
      !Number.isSafeInteger(wallet.realizedCents) ||
      !wallet.holdings || Array.isArray(wallet.holdings) ||
      !Array.isArray(wallet.spotTrades) || !Array.isArray(wallet.predictions) ||
      Object.entries(wallet.holdings).some(([symbol, position]) =>
        !validSymbol(symbol) || !money(position?.units) || !money(position?.costCents))) {
    throw new Error("Saved paper wallet data is invalid. No balance was changed.");
  }
  return wallet;
}

export function parseCoinUnits(quantity) {
  const raw = String(quantity).trim();
  if (!/^(?:\d+(?:\.\d{0,8})?|\.\d{1,8})$/.test(raw)) return null;
  const [whole = "", fraction = ""] = raw.split(".");
  const units = Number(whole || "0") * COIN_SCALE + Number(fraction.padEnd(8, "0"));
  return Number.isSafeInteger(units) && units > 0 ? units : null;
}

export function isTradableQuote(quote, symbol, now = Date.now()) {
  if (!quote || quote.symbol !== symbol || !positive(quote.price) || !positive(quote.at)) return false;
  // Delayed Yahoo snapshots are explicitly labelled in the ticket. Never fill
  // from an indefinitely cached quote even if the HTTP request just succeeded.
  const maxAge = quote.live ? 15_000 : quote.provider === "Yahoo Finance fallback" ? 300_000 : 120_000;
  return now >= quote.at - 5_000 && now - quote.at <= maxAge;
}

export function spotOrder(wallet, { symbol, side, quantity, quote, now = Date.now() }) {
  if (!validSymbol(symbol) || !["BUY", "SELL"].includes(side)) throw new Error("Invalid order.");
  const units = parseCoinUnits(quantity);
  if (!units) throw new Error("Enter a positive quantity with up to 8 decimal places.");
  if (!isTradableQuote(quote, symbol, now)) throw new Error("A fresh market price is required. Refresh the quote and try again.");
  const total = cents(units / COIN_SCALE * quote.price);
  if (!money(total) || total === 0) throw new Error("Order value must be at least $0.01.");
  const current = wallet.holdings[symbol] || { units: 0, costCents: 0 };
  let holding, cashCents, realizedCents = wallet.realizedCents;
  if (side === "BUY") {
    if (total > wallet.cashCents) throw new Error("Insufficient paper funds.");
    holding = { units: current.units + units, costCents: current.costCents + total };
    cashCents = wallet.cashCents - total;
  } else {
    if (units > current.units) throw new Error("Insufficient crypto holdings.");
    const cost = units === current.units ? current.costCents : Math.round(current.costCents * units / current.units);
    holding = { units: current.units - units, costCents: current.costCents - cost };
    cashCents = wallet.cashCents + total;
    realizedCents += total - cost;
  }
  if (!money(holding.units) || !money(holding.costCents) || !money(cashCents) || !Number.isSafeInteger(realizedCents)) throw new Error("Order exceeds simulation limits.");
  const entry = { id: wallet.nextId, symbol, side, units, price: quote.price, totalCents: total, at: now, source: quote.source };
  return { ...wallet, cashCents, realizedCents, holdings: { ...wallet.holdings, [symbol]: holding }, spotTrades: [...wallet.spotTrades, entry], nextId: wallet.nextId + 1 };
}

export function predictionOrder(wallet, { symbol, side, target, expiry, stake, provider = "Binance Spot", now = Date.now() }) {
  if (!validSymbol(symbol) || !PREDICTION_PROVIDERS.includes(provider) || !["YES", "NO"].includes(side) || !positive(target) ||
      !Number.isSafeInteger(expiry) || expiry % 60_000 !== 0 || expiry <= now || expiry - now > 30 * 60_000)
    throw new Error("Choose a valid prediction expiring within 30 minutes.");
  const raw = String(stake).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error("Enter a valid USD stake.");
  const stakeCents = cents(Number(raw));
  if (!money(stakeCents) || stakeCents < 100) throw new Error("Minimum paper stake is $1.");
  if (stakeCents > wallet.cashCents) throw new Error("Insufficient paper funds.");
  const entry = { id: wallet.nextId, symbol, side, target, expiry, provider, stakeCents, at: now, status: "OPEN" };
  return { ...wallet, cashCents: wallet.cashCents - stakeCents, predictions: [...wallet.predictions, entry], nextId: wallet.nextId + 1 };
}

// Settle only from an actual completed minute from the provider locked at entry
// (not the synthesized live chart or another provider).
// The reference is the close of the candle beginning exactly one minute before expiry.
// If the provider's returned window no longer contains that minute, refund instead of guessing.
export function settlePredictions(wallet, symbol, snapshot, now = Date.now()) {
  if (!validSymbol(symbol) || snapshot?.symbol !== symbol || !PREDICTION_PROVIDERS.includes(snapshot?.data_source) ||
      !Array.isArray(snapshot.candles) || snapshot.is_live) return wallet;
  const candles = snapshot.candles.map(c => ({ at: Date.parse(c.time), close: Number(c.close) }))
    .filter(c => Number.isFinite(c.at) && positive(c.close)).sort((a,b) => a.at - b.at);
  if (!candles.length) return wallet;
  const earliest = candles[0].at, latest = candles.at(-1).at;
  let cashCents = wallet.cashCents, realizedCents = wallet.realizedCents, changed = false;
  const predictions = wallet.predictions.map(p => {
    if (p.symbol !== symbol || (p.provider || "Binance Spot") !== snapshot.data_source || p.status !== "OPEN" || now < p.expiry + 5_000 || latest < p.expiry) return p;
    const required = p.expiry - 60_000;
    const candle = candles.find(c => c.at === required);
    if (!candle && earliest <= required) return p;
    const won = candle ? (p.side === "YES" ? candle.close >= p.target : candle.close < p.target) : false;
    const payoutCents = !candle ? p.stakeCents : won ? p.stakeCents * 2 : 0;
    cashCents += payoutCents;
    realizedCents += payoutCents - p.stakeCents;
    changed = true;
    return { ...p, status: !candle ? "REFUNDED" : won ? "WON" : "LOST", closePrice: candle?.close ?? null, payoutCents, settledAt: now };
  });
  return changed ? { ...wallet, cashCents, realizedCents, predictions } : wallet;
}

// If the matching provider remains unavailable for 24 hours after expiry,
// release the demo stake rather than leaving the user's funds locked forever.
export function refundOverduePredictions(wallet, now = Date.now()) {
  let cashCents = wallet.cashCents, changed = false;
  const predictions = wallet.predictions.map(p => {
    if (p.status !== "OPEN" || now < p.expiry + 24 * 60 * 60_000) return p;
    cashCents += p.stakeCents;
    changed = true;
    return { ...p, status: "REFUNDED", payoutCents: p.stakeCents, closePrice: null, settledAt: now };
  });
  return changed ? { ...wallet, cashCents, predictions } : wallet;
}
