import React, { useCallback, useEffect, useRef, useState } from "react";
import API from "../services/api";
import {
  COIN_SCALE, walletKey, readCryptoWallet, parseCoinUnits,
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
  const [amount, setAmount] = useState("100");
  const [amountMode, setAmountMode] = useState("USD");
  const [activeTab, setActiveTab] = useState("holdings");
  const [stake, setStake] = useState("10");
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const dialogRef = useRef(null);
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

  useEffect(() => { setAmount("100"); setAmountMode("USD"); setNotice(""); }, [asset.symbol]);

  useEffect(() => {
    if (!predictionIntent) return;
    setStake("10");
    setConfirm({ kind: "prediction", ...predictionIntent });
    setNotice("");
    clearPrediction();
  }, [predictionIntent, clearPrediction]);

  useEffect(() => {
    if (!confirm) return;
    const previous = document.activeElement;
    const dialog = dialogRef.current;
    dialog?.querySelector("input, button")?.focus();
    const onKey = event => {
      if (event.key === "Escape" && !busy) setConfirm(null);
      if (event.key !== "Tab" || !dialog) return;
      const controls = [...dialog.querySelectorAll("button:not(:disabled), input:not(:disabled)")];
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); if (previous?.isConnected) previous.focus(); };
  }, [confirm, busy]);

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
  const fresh = isTradableQuote(quote, asset.symbol, now);
  const dollars = Number(amount);
  const quantity = amountMode === "USD"
    ? (fresh && Number.isFinite(dollars) && dollars > 0 ? (Math.floor(dollars / quote.price * COIN_SCALE) / COIN_SCALE).toFixed(8) : "")
    : amount;
  const units = parseCoinUnits(quantity);
  const estimated = fresh && units ? Math.round(quote.price * units / COIN_SCALE * 100) : null;
  const validOrder = Boolean(wallet && fresh && units && estimated > 0);
  const holdings = Object.entries(wallet?.holdings || {}).filter(([,p]) => p.units > 0);
  const open = wallet?.predictions.filter(p => p.status === "OPEN") || [];
  const pendingCents = open.reduce((sum, p) => sum + p.stakeCents, 0);
  const recent = [
    ...(wallet?.spotTrades || []).map(t => ({...t, kind:"spot"})),
    ...(wallet?.predictions || []).filter(t => t.status !== "OPEN").map(t => ({...t, kind:"prediction"})),
  ].sort((a,b) => b.id-a.id).slice(0, 30);

  const canBuy = validOrder && estimated <= wallet.cashCents && !busy;
  const canSell = validOrder && units <= position.units && !busy;
  const switchAmountMode = mode => {
    if (amountMode === mode) return;
    if (mode === "USD") setAmount(estimated == null ? "100" : (estimated / 100).toFixed(2));
    else setAmount(quantity || "");
    setAmountMode(mode);
  };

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
      setNotice(confirm.kind === "spot" ? `${confirm.side} order filled using virtual funds.` : `Paper ${confirm.side} position opened.`);
      setActiveTab(confirm.kind === "spot" ? "holdings" : "predictions");
      setConfirm(null);
    } catch (error) {
      setNotice(error?.message || "Could not save the paper order. No balance was changed.");
      setConfirm(null);
    } finally { setBusy(false); }
  }

  return (
    <>
      <section className="crypto-paper cp-ticket-card" id="crypto-paper-wallet" aria-label="Crypto paper trading">
        <div className="cp-header">
          <h2>Paper trade</h2>
          <span className="cp-pill">Virtual USD</span>
        </div>
        <div className="cp-wallet">
          <span>Available balance</span>
          <strong>{usd(wallet?.cashCents)}</strong>
        </div>
        {account.error && <p className="cp-error" role="alert">{account.error}</p>}
        <div className="cp-asset-line">
          <div><strong>{asset.ticker}/USD</strong><div className="cp-muted">Market order</div></div>
          <div className="cp-price"><strong>{fresh ? priceText(quote.price) : "—"}</strong><div className="cp-muted">{fresh ? quote.live ? "Live quote" : "Snapshot quote" : "Quote unavailable"}</div></div>
        </div>
        <div className="cp-ticket">
          <div className="cp-field-heading">
            <label htmlFor="cp-order-amount">{amountMode === "USD" ? "Order amount (USD)" : `Quantity (${asset.ticker})`}</label>
            <div className="cp-segment" aria-label="Order amount unit">
              {["USD", asset.ticker].map(unit => <button key={unit} type="button" aria-pressed={unit === "USD" ? amountMode === "USD" : amountMode === "COIN"} onClick={() => switchAmountMode(unit === "USD" ? "USD" : "COIN")}>{unit}</button>)}
            </div>
          </div>
          <div className="cp-amount-field">
            <span aria-hidden="true">{amountMode === "USD" ? "$" : asset.ticker}</span>
            <input id="cp-order-amount" value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal" type="number" min={amountMode === "USD" ? "0.01" : "0.00000001"} step={amountMode === "USD" ? "0.01" : "0.00000001"} />
          </div>
          <div className="cp-presets">
            {[100, 500, 1000].map(value => <button type="button" key={value} onClick={() => {setAmountMode("USD");setAmount(String(value));}}>${value}</button>)}
            <button type="button" disabled={!position.units} onClick={() => {setAmountMode("COIN");setAmount((position.units / COIN_SCALE).toFixed(8));}}>Max sell</button>
          </div>
          <dl className="cp-order-summary">
            <div><dt>Estimated amount</dt><dd>{units && fresh ? `${qtyText(units)} ${asset.ticker}` : "—"}</dd></div>
            <div><dt>You hold</dt><dd>{qtyText(position.units)} {asset.ticker}</dd></div>
            <div><dt>Order value</dt><dd>{usd(estimated)}</dd></div>
          </dl>
          <div className="cp-actions">
            <button className="cp-buy" disabled={!canBuy} onClick={()=>openSpot("BUY")}>Buy {asset.ticker}</button>
            <button className="cp-sell" disabled={!canSell} onClick={()=>openSpot("SELL")}>Sell {asset.ticker}</button>
          </div>
          <p className="cp-trade-hint">{!fresh ? "Waiting for a recent market quote." : !units || !estimated ? "Enter a valid amount." : estimated > wallet?.cashCents && units > position.units ? "Amount exceeds your available cash and coins." : estimated > wallet?.cashCents ? "Not enough available cash to buy this amount." : units > position.units ? `Hold ${asset.ticker} before selling.` : "Review the order before confirming."}</p>
        </div>
        {notice && <p className="cp-notice" role="status">{notice}</p>}
        <p className="cp-local">Practice only. Wallet is saved in this browser, separate from stock trading.</p>
      </section>

      <section className="crypto-paper cp-portfolio" aria-label="Crypto paper portfolio">
        <div className="cp-portfolio-header">
          <h2>Paper portfolio</h2>
          <div className="cp-portfolio-metrics">
            <div><span>Realized P&amp;L</span><strong className={(wallet?.realizedCents ?? 0) >= 0 ? "cp-positive" : "cp-negative"}>{usd(wallet?.realizedCents)}</strong></div>
            <div><span>Prediction stakes</span><strong>{usd(pendingCents)}</strong></div>
          </div>
        </div>
        <div className="cp-tabs" aria-label="Paper portfolio views">
          {[["holdings", "Holdings", holdings.length], ["predictions", "Open predictions", open.length], ["history", "History", recent.length]].map(([id, label, count]) =>
            <button key={id} type="button" aria-pressed={activeTab === id} onClick={() => setActiveTab(id)}>{label} <span>{count}</span></button>
          )}
        </div>
        {activeTab === "holdings" && (
          !holdings.length ? <div className="cp-empty"><strong>No crypto holdings</strong><span>Buy an asset using paper cash to see it here.</span></div> :
          <div className="cp-scroll"><table><thead><tr><th>Asset</th><th>Quantity</th><th>Cost basis</th><th>Market value</th><th>Unrealized P&amp;L</th></tr></thead><tbody>
            {holdings.map(([symbol, p]) => {
              const mark = isTradableQuote(quote, symbol, now) ? Math.round(p.units / COIN_SCALE * quote.price * 100) : null;
              return <tr key={symbol}><td><strong>{ticker(symbol)}</strong></td><td>{qtyText(p.units)}</td><td>{usd(p.costCents)}</td><td>{usd(mark)}</td><td className={mark == null ? "" : mark >= p.costCents ? "cp-positive" : "cp-negative"}>{mark == null ? "Select asset" : usd(mark - p.costCents)}</td></tr>;
            })}
          </tbody></table></div>
        )}
        {activeTab === "predictions" && (
          !open.length ? <div className="cp-empty"><strong>No open predictions</strong><span>Choose YES or NO in the prediction markets below.</span></div> :
          <div className="cp-scroll"><table><thead><tr><th>Asset</th><th>Side &amp; target</th><th>Stake</th><th>Expiry</th><th>Status</th></tr></thead><tbody>
            {open.map(t => <tr key={t.id}><td><strong>{ticker(t.symbol)}</strong></td><td className={t.side === "YES" ? "cp-positive" : "cp-negative"}>{t.side} · {priceText(t.target)}</td><td>{usd(t.stakeCents)}</td><td>{time(t.expiry)}</td><td>{t.expiry <= now ? "Awaiting candle" : "Open"}</td></tr>)}
          </tbody></table></div>
        )}
        {activeTab === "history" && (
          !recent.length ? <div className="cp-empty"><strong>No completed trades</strong><span>Your paper orders and settled predictions will appear here.</span></div> :
          <div className="cp-scroll cp-history"><table><thead><tr><th>Asset</th><th>Order</th><th>Value / stake</th><th>Status</th><th>Time / expiry</th></tr></thead><tbody>
            {recent.map(t => <tr key={t.id}><td><strong>{ticker(t.symbol)}</strong></td><td className={t.side === "BUY" || t.side === "YES" ? "cp-positive" : "cp-negative"}>{t.side}{t.kind === "spot" ? ` · ${qtyText(t.units)}` : ` · ${priceText(t.target)}`}</td><td>{usd(t.kind === "spot" ? t.totalCents : t.stakeCents)}</td><td>{t.kind === "spot" ? "Filled" : t.status}{t.kind === "prediction" && t.payoutCents != null && <small>{usd(t.payoutCents)} returned</small>}</td><td>{time(t.kind === "spot" ? t.at : t.expiry)}</td></tr>)}
          </tbody></table></div>
        )}
      </section>
      {confirm && <div className="cp-overlay" role="dialog" aria-modal="true" aria-labelledby="cp-confirm-title">
        <div className="crypto-paper cp-dialog" ref={dialogRef}>
          <div className="cp-header"><h3 id="cp-confirm-title">Confirm {confirm.side}</h3><span className="cp-pill">Paper order</span></div>
          {confirm.kind === "spot" ? <>
            <dl className="cp-order-summary">
              <div><dt>Asset</dt><dd>{ticker(confirm.symbol)}/USD</dd></div>
              <div><dt>Quantity</dt><dd>{confirm.quantity} {ticker(confirm.symbol)}</dd></div>
              <div><dt>Market quote</dt><dd>{priceText(confirm.quote.price)}</dd></div>
              <div><dt>Order value</dt><dd>{usd(Math.round(Number(confirm.quantity) * confirm.quote.price * 100))}</dd></div>
            </dl><p className="cp-muted">The quote must still be fresh at confirmation.</p>
          </> : <>
            <p>{ticker(confirm.symbol)} at or above {priceText(confirm.target)} at {time(confirm.expiry)}?</p>
            <label htmlFor="cp-stake">Paper stake (USD)</label><div className="cp-amount-field"><span>$</span><input id="cp-stake" type="number" min="1" step="0.01" value={stake} onChange={e=>setStake(e.target.value)} /></div>
            <dl className="cp-order-summary"><div><dt>Correct prediction returns</dt><dd>{usd(Math.round(Number(stake)*200))}</dd></div><div><dt>Incorrect prediction returns</dt><dd>$0.00</dd></div></dl>
            <p className="cp-muted">Fixed practice payout, not market odds. Settlement: {confirm.provider || "Binance Spot"} candle at expiry. If data is unavailable for 24 hours, or the candle ages out, your stake is refunded.</p>
          </>}
          <div className="cp-actions"><button className="cp-cancel" disabled={busy} onClick={()=>setConfirm(null)}>Cancel</button><button className={confirm.side === "SELL" || confirm.side === "NO" ? "cp-sell" : "cp-buy"} disabled={busy || !wallet || (confirm.kind === "prediction" && (confirm.expiry <= now || !Number.isFinite(Number(stake)) || Number(stake) < 1 || Math.round(Number(stake)*100) > wallet.cashCents))} onClick={submit}>{busy ? "Saving…" : "Confirm paper order"}</button></div>
        </div>
      </div>}
    </>
  );
}
