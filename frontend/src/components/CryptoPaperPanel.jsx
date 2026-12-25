import React, { useCallback, useEffect, useState } from "react";
import API from "../services/api";
import {
  COIN_SCALE, START_CASH_CENTS, walletKey, readCryptoWallet, parseCoinUnits,
  isTradableQuote, spotOrder, predictionOrder, settlePredictions, refundOverduePredictions,
} from "../services/cryptoPaper";
import "./CryptoPaperPanel.css";

const usd = cents => typeof cents === "number" && Number.isFinite(cents)
  ? (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" }) : "—";
const priceText = price => Number.isFinite(price) ? price.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 8 }) : "—";
const qtyText = units => (units / COIN_SCALE).toLocaleString("en-US", { maximumFractionDigits: 8 });
const ticker = symbol => symbol.replace("-USD", "");
const time = stamp => new Date(stamp).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const load = key => {
  try { return { wallet: readCryptoWallet(localStorage, key), error: "" }; }
  catch { return { wallet: null, error: "Your browser could not read the saved paper wallet. Orders are disabled to protect your balance." }; }
};

export default function CryptoPaperPanel({ username, asset, quote, now, predictionIntent, clearPrediction }) {
  const key = walletKey(username);
  const [account, setAccount] = useState(() => load(key));
  const [quantity, setQuantity] = useState("0.001");
  const [stake, setStake] = useState("10");
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const wallet = account.wallet;

  const commit = useCallback(async transform => {
    // Chromium Web Locks serialize writes from two tabs on the same origin.
    const write = () => {
      const current = readCryptoWallet(localStorage, key);
      const next = transform(current);
      if (next !== current) localStorage.setItem(key, JSON.stringify(next));
      setAccount({ wallet: next, error: "" });
      return next;
    };
    return navigator.locks ? navigator.locks.request(key, write) : write();
  }, [key]);

  useEffect(() => {
    const sync = event => { if (event.key === key || event.key === null) setAccount(load(key)); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  useEffect(() => { setQuantity("0.001"); setNotice(""); }, [asset.symbol]);

  useEffect(() => {
    if (!predictionIntent) return;
    setStake("10");
    setConfirm({ kind: "prediction", ...predictionIntent });
    setNotice("");
    clearPrediction();
  }, [predictionIntent, clearPrediction]);

  // Re-fetch provider candles for every expired simulated position, even if
  // another asset is selected. Keep unmatched positions pending, never guess.
  useEffect(() => {
    let active = true, running = false;
    async function settle() {
      if (running) return;
      running = true;
      try {
        const current = await commit(w => refundOverduePredictions(w));
        const symbols = [...new Set(current.predictions.filter(p => p.status === "OPEN" && Date.now() >= p.expiry + 5000).map(p => p.symbol))];
        for (const symbol of symbols) {
          if (!active) break;
          try {
            const { data } = await API.get(`/intraday/${symbol}`, { timeout: 15000 });
            if (active) await commit(w => settlePredictions(w, symbol, data));
          } catch { /* Retry later without changing the wallet. */ }
        }
      } catch { if (active) setAccount(load(key)); }
      finally { running = false; }
    }
    settle();
    const timer = setInterval(settle, 20000);
    return () => { active = false; clearInterval(timer); };
  }, [commit, key]);

  const position = wallet?.holdings[asset.symbol] || { units: 0, costCents: 0 };
  const units = parseCoinUnits(quantity);
  const fresh = isTradableQuote(quote, asset.symbol, now);
  const estimated = fresh && units ? Math.round(quote.price * units / COIN_SCALE * 100) : null;
  const validOrder = Boolean(wallet && fresh && units && estimated > 0);
  const holdings = Object.entries(wallet?.holdings || {}).filter(([,p]) => p.units > 0);
  const open = wallet?.predictions.filter(p => p.status === "OPEN") || [];
  const pendingCents = open.reduce((sum, p) => sum + p.stakeCents, 0);
  const recent = [
    ...(wallet?.spotTrades || []).map(t => ({...t, kind:"spot"})),
    ...(wallet?.predictions || []).map(t => ({...t, kind:"prediction"})),
  ].sort((a,b) => b.id-a.id).slice(0, 30);

  function openSpot(side) {
    if (!validOrder) return;
    setNotice("");
    setConfirm({ kind: "spot", side, symbol: asset.symbol, quantity, quote });
  }
  async function submit() {
    if (busy || !confirm || !wallet) return;
    setBusy(true);
    setNotice("");
    try {
      await commit(w => confirm.kind === "spot"
        ? spotOrder(w, confirm)
        : predictionOrder(w, { ...confirm, stake }));
      setNotice(confirm.kind === "spot" ? `${confirm.side} order filled using virtual funds.` : `Paper ${confirm.side} position opened. Settlement checks the locked provider candle after expiry.`);
      setConfirm(null);
    } catch (error) {
      setNotice(error?.message || "Could not save the paper order. No balance was changed.");
      setConfirm(null);
    } finally { setBusy(false); }
  }

  return (
    <section className="crypto-paper" id="crypto-paper-wallet" aria-label="Crypto paper trading">
      <div className="cp-header">
        <div><h2>Crypto paper trading</h2><p>Practice with virtual USD. No real orders, deposits or withdrawals.</p></div>
        <span className="cp-pill">Simulation only</span>
      </div>
      <p className="cp-local">Starts with {usd(START_CASH_CENTS)} in a separate crypto wallet. Saved in this browser for your account; not synced to the stock portfolio or other devices.</p>
      {account.error && <p className="cp-error" role="alert">{account.error}</p>}
      <div className="cp-stats">
        <div><span>Available paper cash</span><strong>{usd(wallet?.cashCents)}</strong></div>
        <div><span>Open crypto holdings</span><strong>{holdings.length} assets</strong></div>
        <div><span>Prediction stakes locked</span><strong>{usd(pendingCents)}</strong></div>
        <div><span>Realized P&amp;L</span><strong className={(wallet?.realizedCents ?? 0) >= 0 ? "cp-positive" : "cp-negative"}>{usd(wallet?.realizedCents)}</strong></div>
      </div>

      <div className="cp-order">
        <div>
          <h3>Spot order · {asset.ticker}/USD</h3>
          <p>Simulated market fill · fractional quantities up to 8 decimals</p>
          <div className="cp-quote"><strong>{fresh ? priceText(quote.price) : "Waiting for a fresh quote"}</strong><span>{fresh ? `${quote.source}${quote.live ? "" : " (snapshot / may be delayed)"} · ${time(quote.at)}` : "Orders are paused while market data is stale."}</span></div>
          <div className="cp-quote"><span>Your {asset.ticker} balance</span><strong>{qtyText(position.units)}</strong></div>
        </div>
        <div className="cp-ticket">
          <label>Quantity ({asset.ticker})<input value={quantity} onChange={e=>setQuantity(e.target.value)} inputMode="decimal" type="number" min="0.00000001" step="0.00000001" /></label>
          <div className="cp-presets">{[100, 500, 1000].map(amount => <button key={amount} disabled={!fresh} onClick={() => setQuantity((Math.floor(amount / quote.price * COIN_SCALE) / COIN_SCALE).toFixed(8))}>USD {amount}</button>)}<button disabled={!position.units} onClick={() => setQuantity((position.units / COIN_SCALE).toFixed(8))}>Max sell</button></div>
          <div className="cp-estimate"><span>Estimated order value</span><strong>{usd(estimated)}</strong></div>
          <div className="cp-actions">
            <button className="cp-buy" disabled={!validOrder || estimated > wallet.cashCents || busy} onClick={()=>openSpot("BUY")}>Buy {asset.ticker}</button>
            <button className="cp-sell" disabled={!validOrder || units > position.units || busy} onClick={()=>openSpot("SELL")}>Sell {asset.ticker}</button>
          </div>
          {validOrder && estimated > wallet.cashCents && <small>Insufficient available cash for this buy.</small>}
          {validOrder && units > position.units && <small>Sell is limited to your current holdings.</small>}
        </div>
      </div>
      {notice && <p className="cp-notice" role="status">{notice}</p>}

      <div className="cp-bottom">
        <section>
          <h3>Crypto holdings</h3>
          {!holdings.length ? <p className="cp-empty">No open spot positions.</p> : <div className="cp-scroll"><table><thead><tr><th>Asset</th><th>Quantity</th><th>Cost basis</th><th>Market value</th><th>Unrealized P&amp;L</th></tr></thead><tbody>
            {holdings.map(([symbol, p]) => {
              const mark = isTradableQuote(quote, symbol, now) ? Math.round(p.units / COIN_SCALE * quote.price * 100) : null;
              return <tr key={symbol}><td>{ticker(symbol)}</td><td>{qtyText(p.units)}</td><td>{usd(p.costCents)}</td><td>{usd(mark)}</td><td className={mark == null ? "" : mark >= p.costCents ? "cp-positive" : "cp-negative"}>{mark == null ? "Select asset" : usd(mark - p.costCents)}</td></tr>;
            })}
          </tbody></table></div>}
        </section>
        <section>
          <h3>Paper activity</h3>
          {!recent.length ? <p className="cp-empty">No paper trades yet.</p> : <div className="cp-scroll cp-history"><table><thead><tr><th>Asset</th><th>Order</th><th>Value / stake</th><th>Status</th><th>Time / expiry</th></tr></thead><tbody>
            {recent.map(t => <tr key={t.id}><td>{ticker(t.symbol)}</td><td className={t.side === "BUY" || t.side === "YES" ? "cp-positive" : "cp-negative"}>{t.side}{t.kind === "spot" ? ` · ${qtyText(t.units)}` : ` · ${priceText(t.target)}`}</td><td>{usd(t.kind === "spot" ? t.totalCents : t.stakeCents)}</td><td>{t.kind === "spot" ? "Filled" : t.status === "OPEN" && t.expiry <= now ? "Awaiting candle" : t.status}{t.kind === "prediction" && t.payoutCents != null && <small>{usd(t.payoutCents)} returned</small>}</td><td>{time(t.kind === "spot" ? t.at : t.expiry)}</td></tr>)}
          </tbody></table></div>}
        </section>
      </div>
      {confirm && <div className="cp-overlay" role="dialog" aria-modal="true" aria-labelledby="cp-confirm-title">
        <div className="cp-dialog">
          <h3 id="cp-confirm-title">{confirm.kind === "spot" ? `Confirm ${confirm.side} ${confirm.quantity} ${ticker(confirm.symbol)}` : `Confirm paper ${confirm.side} · ${ticker(confirm.symbol)}`}</h3>
          {confirm.kind === "spot" ? <><p>Simulated fill quote: {priceText(confirm.quote.price)}</p><p>Order value: <strong>{usd(Math.round(Number(confirm.quantity) * confirm.quote.price * 100))}</strong></p><p>Quote must still be fresh when confirmed.</p></> : <>
            <p>{ticker(confirm.symbol)} at or above {priceText(confirm.target)} at {time(confirm.expiry)}?</p>
            <label>Paper stake (USD)<input type="number" min="1" step="0.01" value={stake} onChange={e=>setStake(e.target.value)} /></label>
            <p>Fixed practice payout: correct result returns 2× stake; incorrect returns zero. This is not an exchange contract or market odds.</p>
            <p>Settlement uses the {confirm.provider || "Binance Spot"} 1-minute candle ending at expiry. Missing data stays pending; your stake is refunded if the candle ages out or the provider remains unavailable for 24 hours.</p>
          </>}
          <div className="cp-actions"><button className="cp-cancel" disabled={busy} onClick={()=>setConfirm(null)}>Cancel</button><button className="cp-buy" disabled={busy || !wallet || (confirm.kind === "prediction" && (confirm.expiry <= now || Number(stake) < 1 || Math.round(Number(stake)*100) > wallet.cashCents))} onClick={submit}>{busy ? "Saving…" : "Confirm paper order"}</button></div>
        </div>
      </div>}
    </section>
  );
}
