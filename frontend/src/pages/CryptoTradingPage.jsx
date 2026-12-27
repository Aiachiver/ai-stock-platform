import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Chart from "react-apexcharts";
import API, { API_BASE_URL } from "../services/api";
import CryptoPaperPanel from "../components/CryptoPaperPanel";
import { isTradableQuote } from "../services/cryptoPaper";
import CryptoEventPanel from "../components/CryptoEventPanel";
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
  const [modelSnapshot, setModelSnapshot] = useState(null);
  const [snapshotQuote, setSnapshotQuote] = useState(null);
  const [mode, setMode] = useState("events");
  const [timeframe, setTimeframe] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [livePrice, setLivePrice] = useState(null);
  const [paperQuote, setPaperQuote] = useState(null);
  const clearPrediction = useCallback(() => {}, []);
  const [streamStatus, setStreamStatus] = useState("connecting");
  const refreshMarket = useRef(null);
  const previousLivePrice = useRef(null);
  const lastLiveTickAt = useRef(0);
  const pendingTick = useRef(null);
  const [liveDirection, setLiveDirection] = useState("flat");
  const [clockNow, setClockNow] = useState(() => Date.now());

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
        setModelSnapshot(response.data);
        const snapshotAt = Date.parse(response.data?.as_of || response.data?.candles?.at(-1)?.time);
        const snapshotPrice = Number(response.data?.current_price);
        if (Number.isFinite(snapshotAt) && Number.isFinite(snapshotPrice) && snapshotPrice > 0) {
          const candidate = { symbol: asset.symbol, price: snapshotPrice, at: snapshotAt, source: response.data?.data_source || "Market snapshot", provider: response.data?.data_source, live: false };
          setSnapshotQuote(candidate);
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
    refreshMarket.current=()=>load(false);
    setData(null);
    setModelSnapshot(null);
    setSnapshotQuote(null);
    setLivePrice(null);
    setPaperQuote(null);
    previousLivePrice.current = null;
    lastLiveTickAt.current = 0;
    setLiveDirection("flat");
    load(false);
    const timer = setInterval(() => load(true), 30000);
    const fallbackTimer = setInterval(() => { if (Date.now() - lastLiveTickAt.current > 15000) load(true); }, 20000);
    return () => { active = false; refreshMarket.current=null; clearInterval(timer); clearInterval(fallbackTimer); };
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

  // For practice predictions, never mix candle history from one provider
  // with a different exchange's live quote. Use the matching recent snapshot
  // if the live stream and historical provider differ.
  const eventQuote = paperQuote?.provider === modelSnapshot?.data_source &&
    isTradableQuote(paperQuote, asset.symbol, clockNow) ? paperQuote : snapshotQuote;
  const freshPaperQuote = isTradableQuote(paperQuote, asset.symbol, clockNow);
  const statusLabel = freshPaperQuote
    ? paperQuote.live ? "Live · Binance" : "Snapshot · " + (paperQuote.provider || "Market data")
    : streamStatus === "reconnecting" ? "Reconnecting" : "Awaiting recent quote";

  return (
    <main className="crypto-terminal">
      <div className="ct-container">
        <header className="ct-header">
          <div><h1>{mode==="events"?"Crypto predictions":"Crypto spot practice"}</h1><p>{mode==="events"?"Practice price events using virtual INR.":"Practice spot trades using virtual USD."}</p></div>
          <div className="ct-mode-switch" aria-label="Crypto practice mode"><button aria-pressed={mode==="events"} onClick={()=>setMode("events")}>Predictions</button><button aria-pressed={mode==="spot"} onClick={()=>setMode("spot")}>Spot practice</button></div>
        </header>

        <nav className="ct-assets" aria-label="Crypto assets">
          {ASSETS.map(item => <button key={item.symbol} onClick={() => setAsset(item)} aria-pressed={asset.symbol === item.symbol}>
            <strong>{item.ticker}</strong><span>{item.name}</span>
          </button>)}
        </nav>
        {mode==="events"&&<button className="ct-custom-jump" onClick={()=>document.getElementById("custom-crypto-prediction")?.scrollIntoView({behavior:"smooth",block:"start"})}>Custom price prediction ↓</button>}

        <div className={mode==="events"?"ct-trading-grid ct-event-mode":"ct-trading-grid"}>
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
              <Chart key={theme+"-candles"} type="candlestick" height={mode==="events"?245:340} options={chartOptions} series={chartSeries}/>
              <div className="ct-volume-label">Volume</div>
              <Chart key={theme+"-volume"} type="bar" height={mode==="events"?58:88} options={volumeOptions} series={volumeSeries}/>
            </> : <div className="ct-chart-empty">No candles received.</div>}
            {error && data && <p className="ct-data-note">Candle refresh unavailable. Showing last received data.</p>}
          </section>

          {mode==="spot" && (paperUsername ? <CryptoPaperPanel key={paperUsername} username={paperUsername} asset={asset} quote={paperQuote} now={clockNow} predictionIntent={null} clearPrediction={clearPrediction} />
          : <section className="crypto-paper cp-ticket-card"><h2>Paper trade</h2><p>Waiting for your signed-in account…</p></section>)}
        </div>

        <div hidden={mode!=="events"}><CryptoEventPanel username={paperUsername} asset={asset} snapshot={modelSnapshot} quote={eventQuote} now={clockNow} loading={loading} onRefresh={()=>refreshMarket.current?.()}/></div>
      </div>
    </main>
  );
}
