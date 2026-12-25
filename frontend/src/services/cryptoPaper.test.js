import { describe, expect, it } from "vitest";
import { COIN_SCALE, newCryptoWallet, parseCoinUnits, spotOrder, predictionOrder, settlePredictions, walletKey, readCryptoWallet, refundOverduePredictions, isTradableQuote } from "./cryptoPaper";

const now = 1_800_000_000_000;
const quote = { symbol: "BTC-USD", price: 100000, at: now, live: true, source: "Binance" };
const order = (wallet, side, quantity, price = 100000) => spotOrder(wallet, { symbol: "BTC-USD", side, quantity, quote: {...quote, price}, now });
const expiry = now + 300000;
const prediction = (wallet, side = "YES") => predictionOrder(wallet, { symbol: "BTC-USD", side, target: 100000, expiry, stake: "100", now });
const snapshot = close => ({ symbol: "BTC-USD", data_source: "Binance Spot", candles: [
  { time: new Date(expiry - 60000).toISOString(), close },
  { time: new Date(expiry).toISOString(), close: 99999 }
] });

describe("crypto paper wallet", () => {
  it("supports fractional BTC with exact 8-place units and keeps the stock account separate", () => {
    const initial = newCryptoWallet();
    const bought = order(initial, "BUY", "0.025");
    expect(initial.cashCents).toBe(1000000);
    expect(bought.cashCents).toBe(750000);
    expect(bought.holdings["BTC-USD"].units).toBe(2500000);
    const sold = order(bought, "SELL", "0.01", 110000);
    expect(sold.cashCents).toBe(860000);
    expect(sold.holdings["BTC-USD"]).toEqual({ units: 1500000, costCents: 150000 });
    expect(sold.realizedCents).toBe(10000);
  });
  it("rejects insufficient cash, excess sales, invalid quantity, wrong symbol and stale quotes", () => {
    const w = newCryptoWallet();
    expect(() => order(w, "BUY", "1")).toThrow(/Insufficient/);
    expect(() => order(w, "SELL", "0.001")).toThrow(/Insufficient/);
    expect(parseCoinUnits("0.000000001")).toBeNull();
    expect(parseCoinUnits("-1")).toBeNull();
    expect(parseCoinUnits(".1")).toBe(COIN_SCALE / 10);
    expect(() => spotOrder(w, {symbol:"BTC-USD", side:"BUY", quantity:".01", quote, now:now+16000})).toThrow(/fresh/);
    expect(() => spotOrder(w, {symbol:"ETH-USD", side:"BUY", quantity:".01", quote, now})).toThrow(/fresh/);
  });
  it("deducts a prediction stake and settles once using the exact completed candle", () => {
    const w = prediction(newCryptoWallet());
    expect(w.cashCents).toBe(990000);
    expect(settlePredictions(w,"BTC-USD",snapshot(100000),expiry)).toBe(w);
    const settled = settlePredictions(w,"BTC-USD",snapshot(100000),expiry+5000);
    expect(settled.predictions[0].status).toBe("WON");
    expect(settled.cashCents).toBe(1010000);
    expect(settlePredictions(settled,"BTC-USD",snapshot(100000),expiry+6000)).toBe(settled);
  });
  it("NO loses on equality; missing candle or fallback never fabricates an outcome", () => {
    const w = prediction(newCryptoWallet(),"NO");
    const settled = settlePredictions(w,"BTC-USD",snapshot(100000),expiry+6000);
    expect(settled.predictions[0].status).toBe("LOST");
    expect(settled.cashCents).toBe(990000);
    expect(settlePredictions(w,"BTC-USD",{...snapshot(99999),data_source:"Yahoo Finance fallback"},expiry+6000)).toBe(w);
    const voided = settlePredictions(w,"BTC-USD",{ ...snapshot(99999), candles: snapshot(99999).candles.slice(1) }, expiry+6000);
    expect(voided.predictions[0].status).toBe("REFUNDED");
    expect(voided.cashCents).toBe(1000000);
  });
  it("supports delayed quotes and locks settlement to the selected provider", () => {
    const delayed = {...quote, live:false, provider:"Yahoo Finance fallback", at:now-240000};
    expect(isTradableQuote(delayed,"BTC-USD",now)).toBe(true);
    expect(isTradableQuote(delayed,"BTC-USD",now+61000)).toBe(false);
    const w = predictionOrder(newCryptoWallet(), {symbol:"BTC-USD",side:"YES",target:100000,expiry,stake:"100",now,provider:"Yahoo Finance fallback"});
    expect(settlePredictions(w,"BTC-USD",snapshot(100001),expiry+6000)).toBe(w);
    const settled = settlePredictions(w,"BTC-USD",{...snapshot(100001),data_source:"Yahoo Finance fallback"},expiry+6000);
    expect(settled.predictions[0].status).toBe("WON");
    expect(refundOverduePredictions(w,expiry+24*60*60000).cashCents).toBe(1000000);
  });
  it("scopes persisted wallets by account and never resets corrupt storage silently", () => {
    const map = new Map();
    const storage = {getItem:key=>map.get(key)||null};
    map.set(walletKey("alice"),JSON.stringify(order(newCryptoWallet(),"BUY","0.01")));
    expect(readCryptoWallet(storage,walletKey("alice")).cashCents).toBe(900000);
    expect(readCryptoWallet(storage,walletKey("bob")).cashCents).toBe(1000000);
    map.set(walletKey("bob"),"{");
    expect(()=>readCryptoWallet(storage,walletKey("bob"))).toThrow();
  });
});
