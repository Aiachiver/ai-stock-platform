import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Chart from "react-apexcharts";
import API, { API_BASE_URL } from "../services/api";
import CryptoPaperPanel from "../components/CryptoPaperPanel";
import { isTradableQuote, PREDICTION_PROVIDERS } from "../services/cryptoPaper";
import "./CryptoTradingPage.css";

const ASSETS = [
  { symbol: "BTC-USD", name: "Bitcoin", ticker: "BTC" },
  { symbol: "ETH-USD", name: "Ethereum", ticker: "ETH" },
  { symbol: "SOL-USD", name: "Solana", ticker: "SOL" },
  { symbol: "XRP-USD", name: "XRP", ticker: "XRP" },
  { symbol: "DOGE-USD", name: "Dogecoin", ticker: "DOGE" },
  { symbol: "BNB-USD", name: "BNB", ticker: "BNB" }
];
const usd = (n) => n != null && Number.isFinite(Number(n)) ? Number(n).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: Math.abs(Number(n)) < 1 ? 6 : 2 }) : "—";

export default function CryptoTradingPage({ username, theme = "light" }) {
  const [asset, setAsset] = useState(ASSETS[0]);
  const [paperIdentity, setPaperIdentity] = useState("");
  const paperUsername = username || paperIdentity;
  const [data, setData] = useState(null);
  const [timeframe, setTimeframe] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [livePrice, setLivePrice] = useState(null);
  const [paperQuote, setPaperQuote] = useState(null);
  const [predictionIntent, setPredictionIntent] = useState(null);
  const clearPrediction = useCallback(() => setPredictionIntent(null), []);
  const [streamStatus, setStreamStatus] = useState("connecting");
  const previousLivePrice = useRef(null);
  const lastLiveTickAt = useRef(0);
  const pendingTick = useRef(null);
  const [liveDirection, setLiveDirection] = useState("flat");
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [customExpiryTime, setCustomExpiryTime] = useState("");
  const [customTargetPrice, setCustomTargetPrice] = useState("");
  const lockedTargetsRef = useRef({ key: "", values: [] });

  useEffect(() => {
    if (username) return;
    let active = true;
    API.get("/me").then(({ data }) => { if (active && data?.username) setPaperIdentity(data.username); }).catch(() => {});
    return () => { active = false; };
  }, [username]);

  useEffect(() => {
    let active = true, inFlight = false;
    const load = async (quiet = false) => {
      if (inFlight) return;
      inFlight = true;
      if (!quiet && active) setLoading(true);
      try {
        const response = await API.get(`/intraday/${asset.symbol}`, { timeout: 15000 });
        if (!active) return;
        setData(response.data);
        const snapshotAt = Date.parse(response.data?.as_of || response.data?.candles?.at(-1)?.time);
        const snapshotPrice = Number(response.data?.current_price);
        if (Number.isFinite(snapshotAt) && Number.isFinite(snapshotPrice) && snapshotPrice > 0) {
          const candidate = { symbol: asset.symbol, price: snapshotPrice, at: snapshotAt, source: response.data?.data_source || "Market snapshot", provider: response.data?.data_source, live: false };
          setPaperQuote(old => old?.symbol === asset.symbol && old.at >= candidate.at ? old : candidate);
        }
        setError("");
      } catch {
        if (active) setError("Crypto candles are temporarily unavailable. The data provider may be delayed or rate-limited.");
      } finally {
        inFlight = false;
        if (active && !quiet) setLoading(false);
      }
    };
    setData(null);
    setLivePrice(null);
    setPaperQuote(null);
    previousLivePrice.current = null;
    lastLiveTickAt.current = 0;
    setLiveDirection("flat");
    load(false);
    const timer = setInterval(() => load(true), 120000);
    const fallbackTimer = setInterval(() => { if (Date.now() - lastLiveTickAt.current > 15000) load(true); }, 20000);
    return () => { active = false; clearInterval(timer); clearInterval(fallbackTimer); };
  }, [asset]);

  // Exchange trade ticks update the live quote and the currently forming candle.
  useEffect(() => {
    let socket;
    let retryTimer;
    let stopped = false;
    let retryDelay = 1000;
    const connect = () => {
      if (stopped) return;
      const wsBase = API_BASE_URL.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
      socket = new WebSocket(`${wsBase}/ws/crypto/${asset.symbol}`);
      socket.onopen = () => { retryDelay = 1000; setStreamStatus("connecting"); };
      socket.onmessage = (event) => {
        if (stopped) return;
        try {
          const tick = JSON.parse(event.data);
          if (tick.status === "connected") { setStreamStatus("live"); return; }
          if (tick.status === "reconnecting") { setStreamStatus("reconnecting"); return; }
          if (!Number.isFinite(Number(tick.price))) return;
          pendingTick.current = tick;
          setStreamStatus("live");
        } catch { /* Ignore malformed messages and keep the stream alive. */ }
      };
      socket.onerror = () => setStreamStatus("reconnecting");
      socket.onclose = () => {
        if (!stopped) {
          setStreamStatus("reconnecting");
          retryTimer = setTimeout(connect, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 15000);
        }
      };
    };
    connect();
    const publishTimer = setInterval(() => {
      const tick = pendingTick.current;
      if (!tick) return;
      pendingTick.current = null;
      const price = Number(tick.price);
      const stamp = Number(tick.event_time) || Date.now();
      const previousPrice = previousLivePrice.current;
      setLiveDirection(previousPrice == null ? "flat" : price > previousPrice ? "up" : price < previousPrice ? "down" : "flat");
      previousLivePrice.current = price;
      setLivePrice(price);
      const exchangeTime = Number(tick.event_time);
      if (Number.isFinite(exchangeTime) && exchangeTime > 0 && price > 0) {
        lastLiveTickAt.current = Date.now();
        setPaperQuote(old => old?.symbol === asset.symbol && old.at > exchangeTime ? old : { symbol: asset.symbol, price, at: exchangeTime, source: "Binance Spot live trades", provider: "Binance Spot", live: true });
      }
      setData(previous => {
        if (!previous) return previous;
        const history = [...(previous.candles || [])];
        const minute = Math.floor(stamp / 60000) * 60000;
        const last = history[history.length - 1];
        if (last && Math.floor(new Date(last.time).getTime() / 60000) === Math.floor(stamp / 60000)) {
          history[history.length - 1] = { ...last, high: Math.max(Number(last.high), price), low: Math.min(Number(last.low), price), close: price, volume: Number(last.volume || 0) + Number(tick.quantity || 0) };
        } else {
          history.push({ time: new Date(minute).toISOString(), open: last ? Number(last.close) : price, high: price, low: price, close: price, volume: Number(tick.quantity || 0) });
        }
        return { ...previous, current_price: price, candles: history.slice(-240), data_source: "Binance Spot live trades", is_live: true };
      });
    }, 1000);
    return () => {
      clearInterval(publishTimer);
      pendingTick.current = null;
      stopped = true;
      clearTimeout(retryTimer);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    };
  }, [asset]);

  useEffect(() => { const timer = setInterval(() => setClockNow(Date.now()), 1000); return () => clearInterval(timer); }, []);

  const candles = useMemo(() => {
    const raw = data?.candles || [];
    if (timeframe === 1) return raw;
    const buckets = new Map();
    raw.forEach((c) => {
      const stamp = new Date(c.time).getTime();
      const key = Math.floor(stamp / (timeframe * 60000));
      const existing = buckets.get(key);
      if (!existing) buckets.set(key, { ...c, _stamp: stamp });
      else {
        existing.high = Math.max(existing.high, c.high);
        existing.low = Math.min(existing.low, c.low);
        existing.close = c.close;
        existing.volume += c.volume || 0;
        existing.time = c.time;
      }
    });
    return [...buckets.values()].sort((a, b) => a._stamp - b._stamp);
  }, [data, timeframe]);

  const chartSeries = useMemo(() => [{ name: asset.ticker, data: candles.map(c => ({ x: new Date(c.time).getTime(), y: [c.open, c.high, c.low, c.close] })) }], [candles, asset]);
  const volumeSeries = useMemo(() => [{ name: "Volume", data: candles.map(c => ({ x: new Date(c.time).getTime(), y: c.volume || 0 })) }], [candles]);

  const currentChartPrice = livePrice ?? data?.current_price;
  const dark = theme === "dark";
  const chartText = dark ? "#a7b2c3" : "#625967";
  const chartGrid = dark ? "#2b394a" : "#e8ded9";
  const priceLineColor = liveDirection === "up" ? "#087f5b" : liveDirection === "down" ? "#ad3548" : "#76536f";
  const chartOptions = {
    chart: { type: "candlestick", background: "transparent", foreColor: chartText, toolbar: { show: true }, animations: { enabled: true, speed: 250, dynamicAnimation: { enabled: true, speed: 250 } } },
    theme: { mode: dark ? "dark" : "light" },
    plotOptions: { candlestick: { colors: { upward: "#13805b", downward: "#c64d5b" }, wick: { useFillColor: true } } },
    xaxis: { type: "datetime", labels: { datetimeUTC: false } },
    yaxis: { tooltip: { enabled: true }, labels: { formatter: v => usd(v) } },
    annotations: currentChartPrice != null ? { yaxis: [{ y: Number(currentChartPrice), borderColor: priceLineColor, strokeDashArray: 5, label: { text: usd(currentChartPrice), position: "right", borderColor: priceLineColor, style: { background: priceLineColor, color: "#fff", fontSize: "12px", fontWeight: 700 }, offsetX: -4 } }] } : {},
    grid: { borderColor: chartGrid, strokeDashArray: 3 },
    tooltip: { theme: dark ? "dark" : "light", x: { format: "HH:mm:ss" } },
    noData: { text: "No crypto candles available" }
  };
  const volumeOptions = {
    chart: { type: "bar", background: "transparent", foreColor: chartText, toolbar: { show: false } },
    theme: { mode: dark ? "dark" : "light" }, plotOptions: { bar: { columnWidth: "65%" } },
    colors: [dark ? "#7889a6" : "#b3a0b2"], dataLabels: { enabled: false },
    xaxis: { type: "datetime", labels: { show: false } }, yaxis: { labels: { show: false } },
    grid: { show: false }, tooltip: { theme: dark ? "dark" : "light" }
  };

  const binaryMarkets = useMemo(() => {
    const closes=(data?.candles||[]).map(c=>Number(c.close)).filter(v=>Number.isFinite(v)&&v>0);
    const spot=Number(livePrice ?? data?.current_price ?? closes.at(-1));
    if(!Number.isFinite(spot)||spot<=0||closes.length<20)return [];
    const returns=[];for(let i=Math.max(1,closes.length-61);i<closes.length;i++)returns.push(Math.log(closes[i]/closes[i-1]));
    if(returns.length<15)return [];
    const mean=returns.reduce((a,b)=>a+b,0)/returns.length,variance=returns.reduce((a,b)=>a+(b-mean)**2,0)/(returns.length-1);
    const sigma=Math.sqrt(Math.max(variance,1e-12));
    const erf=x=>{const sign=x<0?-1:1;x=Math.abs(x);const t=1/(1+0.3275911*x);const y=1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x);return sign*y;};
    const estimate=(target,horizon)=>{const drift=mean*horizon*0.25,hs=Math.max(sigma*Math.sqrt(horizon),1e-8),expected=spot*Math.exp(drift),z=(Math.log(target/spot)-drift)/hs,yes=Math.max(0,Math.min(1,0.5*(1-erf(z/Math.sqrt(2)))));return{target,yes:yes*100,no:(1-yes)*100,spot,expected,horizon};};
    const now=new Date(clockNow),nextSlot=new Date(now);nextSlot.setSeconds(0,0);nextSlot.setMinutes(Math.ceil((now.getMinutes()+1)/5)*5);
    const targetKey=asset.symbol+":"+nextSlot.getTime();
    if(lockedTargetsRef.current.key!==targetKey){
      const values=[0,1,2].map(slot=>{
        const horizon=Math.max(0.25,(nextSlot.getTime()+slot*5*60000-now.getTime())/60000);
        return Number((spot*Math.exp(mean*horizon*0.25+0.5*sigma*Math.sqrt(horizon))).toFixed(2));
      });
      lockedTargetsRef.current={key:targetKey,values};
    }
    const standard=[5,10,15].map((labelMinutes,slot)=>{const expiry=new Date(nextSlot.getTime()+slot*5*60000),horizon=Math.max(0.25,(expiry.getTime()-now.getTime())/60000),base=estimate(lockedTargetsRef.current.values[slot],horizon);return{...base,id:slot,labelMinutes,expiryMs:expiry.getTime(),expiryLabel:expiry.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})};});
    let custom=null;
    const target=Number(customTargetPrice);
    if(customExpiryTime&&Number.isFinite(target)&&target>0){
      const [hours,minutes]=customExpiryTime.split(":").map(Number);
      if(Number.isInteger(hours)&&Number.isInteger(minutes)){
        const expiry=new Date(now);expiry.setHours(hours,minutes,0,0);
        if(expiry<=now)expiry.setDate(expiry.getDate()+1);
        const horizon=(expiry.getTime()-now.getTime())/60000;
        if(horizon>0)custom={...estimate(target,horizon),id:"custom",labelMinutes:null,expiryMs:expiry.getTime(),expiryLabel:expiry.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})};
      }
    }
    return custom?[...standard,custom]:standard;
  },[asset.symbol,data,livePrice,clockNow,customExpiryTime,customTargetPrice]);


  const freshPaperQuote = isTradableQuote(paperQuote, asset.symbol, clockNow);
  const statusLabel = freshPaperQuote
    ? paperQuote.live ? "Live · Binance" : "Snapshot · " + (paperQuote.provider || "Market data")
    : streamStatus === "reconnecting" ? "Reconnecting" : "Awaiting recent quote";
  const canPredict = Boolean(paperUsername && freshPaperQuote && PREDICTION_PROVIDERS.includes(paperQuote?.provider));

  return (
    <main className="crypto-terminal">
      <div className="ct-container">
        <header className="ct-header">
          <div><h1>Crypto trading</h1><p>Market prices, virtual trades and price predictions.</p></div>
        </header>

        <nav className="ct-assets" aria-label="Crypto assets">
          {ASSETS.map(item => <button key={item.symbol} onClick={() => setAsset(item)} aria-pressed={asset.symbol === item.symbol}>
            <strong>{item.ticker}</strong><span>{item.name}</span>
          </button>)}
        </nav>

        <div className="ct-trading-grid">
          <section className="ct-card ct-chart" aria-label={asset.name + " market chart"}>
            <div className="ct-chart-header">
              <div><h2>{asset.name} <span>{asset.ticker}/USD</span></h2>
                <div className="ct-market-price"><strong>{usd(currentChartPrice)}</strong><span className={Number(data?.change_pct) >= 0 ? "cp-positive" : "cp-negative"}>{data?.change_pct == null ? "—" : `${data.change_pct > 0 ? "+" : ""}${data.change_pct}% today`}</span></div>
              </div>
              <span className={`ct-feed ${freshPaperQuote && paperQuote.live ? "ct-feed-live" : ""}`}><i aria-hidden="true"/>{statusLabel}</span>
            </div>
            <div className="ct-chart-toolbar">
              <div className="ct-intervals" aria-label="Candle interval">{[1,5,15,30].map(m => <button key={m} aria-pressed={timeframe === m} onClick={() => setTimeframe(m)}>{m}m</button>)}</div>
              {paperQuote?.at && <span>Updated {new Date(paperQuote.at).toLocaleTimeString([], {hour:"numeric", minute:"2-digit", second:"2-digit"})}</span>}
            </div>
            {loading && !data ? <div className="ct-chart-empty">Loading market data…</div> : error && !data ? <div className="ct-chart-empty">{error}</div> : candles.length ? <>
              <Chart key={theme+"-candles"} type="candlestick" height={340} options={chartOptions} series={chartSeries}/>
              <div className="ct-volume-label">Volume</div>
              <Chart key={theme+"-volume"} type="bar" height={88} options={volumeOptions} series={volumeSeries}/>
            </> : <div className="ct-chart-empty">No candles received.</div>}
            {error && data && <p className="ct-data-note">Candle refresh unavailable. Showing last received data.</p>}
          </section>

          {paperUsername ? <CryptoPaperPanel key={paperUsername} username={paperUsername} asset={asset} quote={paperQuote} now={clockNow} predictionIntent={predictionIntent} clearPrediction={clearPrediction} />
          : <section className="crypto-paper cp-ticket-card"><h2>Paper trade</h2><p>Waiting for your signed-in account…</p></section>}
        </div>

        <section className="ct-card ct-predictions">
          <div className="ct-prediction-header">
            <div><h2>Price predictions</h2><p>Practice YES / NO positions using your paper wallet.</p></div>
            <span className="ct-tag">{asset.ticker}/USD</span>
          </div>
          {binaryMarkets.length ? <div className="ct-prediction-grid">{binaryMarkets.map(m => <article className="ct-market-card" key={m.id}>
            <div className="ct-market-meta"><span>{m.id === "custom" ? "Custom" : `${m.labelMinutes} min`}</span><span>Closes {m.expiryLabel}</span></div>
            <h3>Will {asset.ticker} reach {usd(m.target)} or higher?</h3>
            <div className="ct-odds-label">Estimated probability</div>
            <div className="ct-odds">
              <div className="ct-yes"><span>YES</span><strong className="cp-positive">{m.yes.toFixed(1)}%</strong></div>
              <div className="ct-no"><span>NO</span><strong className="cp-negative">{m.no.toFixed(1)}%</strong></div>
            </div>
            <div className="ct-market-detail"><span>Expected price</span><strong>{usd(m.expected)}</strong></div>
            <div className="crypto-prediction-actions">
              {["YES","NO"].map(side => <button key={side} className={`crypto-prediction-action ${side === "YES" ? "cp-buy" : "cp-sell"}`}
                disabled={!canPredict || m.expiryMs <= clockNow || m.expiryMs - clockNow > 30 * 60000}
                onClick={() => setPredictionIntent({symbol:asset.symbol, side, target:m.target, expiry:m.expiryMs, provider:paperQuote.provider})}>Paper {side}</button>)}
            </div>
            {m.id === "custom" && m.expiryMs - clockNow > 30 * 60000 && <p className="ct-card-hint">Choose an expiry within 30 minutes to trade.</p>}
          </article>)}</div> : <div className="ct-prediction-empty">Waiting for enough one-minute candles.</div>}
          <details className="ct-custom">
            <summary>Custom prediction</summary>
            <div className="ct-custom-fields">
              <label>Expiry time<input type="time" value={customExpiryTime} onChange={e=>setCustomExpiryTime(e.target.value)} /></label>
              <label>Target price (USD)<input type="number" min="0" step="any" placeholder="e.g. 61500" value={customTargetPrice} onChange={e=>setCustomTargetPrice(e.target.value)} /></label>
              <button onClick={()=>{setCustomExpiryTime("");setCustomTargetPrice("");}}>Clear</button>
            </div>
          </details>
          <p className="ct-data-note">{!canPredict ? "Paper positions need a recent supported provider quote. " : ""}Estimates are experimental, not calibrated odds. Practice payouts are fixed; expiry uses the selected provider’s candle.</p>
        </section>
      </div>
    </main>
  );
}
