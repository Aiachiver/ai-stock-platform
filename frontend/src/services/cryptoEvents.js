// Price-event practice wallet. All amounts are virtual INR paise, never real money.
import { CRYPTO_SYMBOLS, PREDICTION_PROVIDERS, isTradableQuote } from "./cryptoPaper";

export const EVENT_START_PAISE = 1_000_000;
export const MIN_STAKE_PAISE = 100;
export const CLOSE_BUFFER_MS = 30_000;
export const TICKET_TTL_MS = 60_000;
const MINUTE = 60_000;
const FIVE_MINUTES = 5 * MINUTE;
const knownSymbol = value => CRYPTO_SYMBOLS.includes(value);
const knownProvider = value => PREDICTION_PROVIDERS.includes(value);
const positive = value => Number.isFinite(value) && value > 0;
const safeMoney = value => Number.isSafeInteger(value) && value >= 0;
export function eventTargetPrice(value) {
  if (!positive(value)) return null;
  const digits=value>=1?2:value>=.01?6:8;
  const rounded=Number(value.toFixed(digits));
  return rounded>0?rounded:null;
}
export const virtualRupees = paise => Number.isFinite(paise)
  ? (paise / 100).toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 })
  : "—";

export function eventWalletKey(username) {
  if (!username) throw new Error("Sign in to open the practice wallet.");
  return "tradesight:crypto-events:inr:v1:" + encodeURIComponent(username);
}
export function newEventWallet() {
  return { version: 1, cashPaise: EVENT_START_PAISE, realizedPaise: 0, nextId: 1, positions: [] };
}
export function readEventWallet(storage, key) {
  const raw = storage.getItem(key);
  if (!raw) return newEventWallet();
  const w = JSON.parse(raw);
  if (w?.version !== 1 || !safeMoney(w.cashPaise) || !Number.isSafeInteger(w.realizedPaise) ||
      !Number.isSafeInteger(w.nextId) || w.nextId < 1 || !Array.isArray(w.positions) ||
      w.positions.some(p => !p || !Number.isSafeInteger(p.id) || !knownSymbol(p.symbol) ||
        !knownProvider(p.provider) || !["YES", "NO"].includes(p.side) || !positive(p.target) ||
        !Number.isSafeInteger(p.expiry) || !safeMoney(p.stakePaise) || p.stakePaise < MIN_STAKE_PAISE ||
        !safeMoney(p.winReturnPaise) || p.winReturnPaise < p.stakePaise ||
        !["OPEN", "WON", "LOST", "REFUNDED"].includes(p.status))) {
    throw new Error("Saved prediction wallet cannot be read safely. No balance was changed.");
  }
  return w;
}

export function parseStakePaise(value) {
  const raw = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ""] = raw.split(".");
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return safeMoney(paise) && paise >= MIN_STAKE_PAISE ? paise : null;
}

// A displayed model probability is only an illustrative simulation quote. It is
// not an actual market price, a calibrated probability, or a recommendation.
export function demoMultiplierHundredths(probabilityBps) {
  if (!Number.isInteger(probabilityBps) || probabilityBps < 1000 || probabilityBps > 9000) return null;
  return Math.floor(1_000_000 / probabilityBps);
}
export function demoReturnPaise(stakePaise, probabilityBps) {
  const multiplier = demoMultiplierHundredths(probabilityBps);
  if (multiplier == null || !safeMoney(stakePaise)) return null;
  const value = Math.floor(stakePaise * multiplier / 100);
  return safeMoney(value) ? value : null;
}

function cleanCandles(snapshot) {
  return [...new Map((snapshot?.candles || []).map(c => [Date.parse(c.time), Number(c.close)])).entries()]
    .filter(([at, close]) => Number.isFinite(at) && at % MINUTE === 0 && positive(close))
    .sort((a,b) => a[0]-b[0]).map(([at,close]) => ({at,close}));
}

function modelInput(snapshot, quote, symbol, now) {
  if (!knownSymbol(symbol) || !knownProvider(quote?.provider) || snapshot?.data_source !== quote.provider ||
      snapshot?.symbol !== symbol || snapshot.is_live || !Array.isArray(snapshot.candles) ||
      quote.symbol!==symbol || !positive(quote.price) || !positive(quote.at) || quote.at>now+5000 || now-quote.at>15*MINUTE) return null;
  const candles = cleanCandles(snapshot).filter(c => c.at + MINUTE <= Math.min(now,quote.at+MINUTE));
  const candleAge=candles.length?now-(candles.at(-1).at+MINUTE):Infinity;
  if (candles.length < 21 || candleAge > 15*MINUTE) return null;
  const indicative=!isTradableQuote(quote,symbol,now) || candleAge>6*MINUTE;
  const returns=[];
  for (let i=Math.max(1,candles.length-60);i<candles.length;i++) {
    if (candles[i].at-candles[i-1].at === MINUTE) returns.push(Math.log(candles[i].close/candles[i-1].close));
  }
  if (returns.length < 20) return null;
  const mean=returns.reduce((a,b)=>a+b,0)/returns.length;
  const variance=returns.reduce((a,b)=>a+(b-mean)**2,0)/(returns.length-1);
  return {candles,mean,sigma:Math.sqrt(Math.max(variance,1e-12)),samples:returns.length,indicative};
}

function normalCdf(x) {
  const sign=x<0?-1:1, a=Math.abs(x)/Math.sqrt(2), t=1/(1+0.3275911*a);
  const erf=1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-a*a);
  return 0.5*(1+sign*erf);
}
function estimate(model, quote, target, expiry, now) {
  const minutes=Math.max(.25,(expiry-now)/MINUTE);
  const drift=model.mean*minutes*.25;
  const volatility=model.sigma*Math.sqrt(minutes);
  const raw=1-normalCdf((Math.log(target/quote.price)-drift)/Math.max(volatility,1e-8));
  // Shrink toward neutral and cap extremes: this simple heuristic is unvalidated.
  const yesBps=Math.round(Math.max(.1,Math.min(.9,.5+(raw-.5)*.8))*10000);
  return {yesBps,noBps:10000-yesBps,expected:quote.price*Math.exp(drift),samples:model.samples,
    lean:yesBps>=6000?"YES":yesBps<=4000?"NO":"NEUTRAL"};
}

// Each regular event opens 15 minutes before its expiry. Its reference is
// the completed minute strictly before opening, so streaming ticks never
// move a displayed target. Provider/source is part of the market identity.
export function buildPriceEvents(snapshot, quote, symbol, now = Date.now(), custom = null) {
  const model=modelInput(snapshot,quote,symbol,now);
  if (!model) return [];
  const firstExpiry=Math.floor(now/FIVE_MINUTES)*FIVE_MINUTES+FIVE_MINUTES;
  const cards=[];
  const add=(expiry,rawTarget,kind)=>{
    const target=eventTargetPrice(rawTarget);
    if (!positive(target) || expiry<=now || expiry-now>30*MINUTE || !Number.isSafeInteger(expiry) || expiry%MINUTE!==0) return;
    const forecast=estimate(model,quote,target,expiry,model.indicative?Math.min(quote.at,now):now);
    cards.push({id:kind+":"+symbol+":"+quote.provider+":"+expiry+":"+target,kind,symbol,provider:quote.provider,
      expiry,target,spot:quote.price,quote,indicative:model.indicative,...forecast});
  };
  for (let slot=0;slot<3;slot++) {
    const expiry=firstExpiry+slot*FIVE_MINUTES;
    const anchor=model.candles.find(c => c.at === expiry-16*MINUTE);
    if(anchor) add(expiry,anchor.close,"regular");
  }
  if(custom && positive(custom.target)) add(custom.expiry,custom.target,"custom");
  return cards;
}

export function placeEvent(wallet, { market, side, stake, now = Date.now(), openedAt = now, currentQuote = market?.quote }) {
  if (!market || market.indicative || !knownSymbol(market.symbol) || !knownProvider(market.provider) ||
      !["YES","NO"].includes(side) || !positive(market.target) ||
      !Number.isSafeInteger(market.expiry) || market.expiry%MINUTE!==0 ||
      market.expiry-now<=CLOSE_BUFFER_MS || market.expiry-now>30*MINUTE)
    throw new Error("This price event is closing or has expired.");
  if (!Number.isFinite(openedAt) || openedAt > now || now-openedAt > TICKET_TTL_MS ||
      !isTradableQuote(market.quote,market.symbol,openedAt) || market.quote.provider!==market.provider ||
      !isTradableQuote(currentQuote,market.symbol,now) || currentQuote.provider!==market.provider)
    throw new Error("The practice quote expired or its provider changed. Open a new ticket.");
  const probabilityBps=side==="YES"?market.yesBps:market.noBps;
  if (market.yesBps+market.noBps!==10000 || demoMultiplierHundredths(probabilityBps)==null)
    throw new Error("The practice estimate is unavailable.");
  const stakePaise=parseStakePaise(stake);
  if (stakePaise==null) throw new Error("Minimum virtual stake is ₹1, with up to two decimals.");
  if (stakePaise>wallet.cashPaise) throw new Error("Not enough virtual balance.");
  const winReturnPaise=demoReturnPaise(stakePaise,probabilityBps);
  if (winReturnPaise==null || !safeMoney(wallet.cashPaise-stakePaise+winReturnPaise)) throw new Error("Amount exceeds practice limits.");
  const position={id:wallet.nextId,symbol:market.symbol,provider:market.provider,side,
    target:market.target,expiry:market.expiry,stakePaise,winReturnPaise,probabilityBps,at:now,status:"OPEN"};
  return {...wallet,cashPaise:wallet.cashPaise-stakePaise,nextId:wallet.nextId+1,positions:[...wallet.positions,position]};
}

export function settleEvents(wallet, symbol, snapshot, now = Date.now()) {
  if (!knownSymbol(symbol) || snapshot?.symbol!==symbol || !knownProvider(snapshot?.data_source) ||
      !Array.isArray(snapshot.candles) || snapshot.is_live) return wallet;
  const candles=cleanCandles(snapshot);
  if(!candles.length) return wallet;
  let cashPaise=wallet.cashPaise,realizedPaise=wallet.realizedPaise,changed=false;
  const positions=wallet.positions.map(p=>{
    if(p.status!=="OPEN" || p.symbol!==symbol || p.provider!==snapshot.data_source ||
      now<p.expiry+5000 || candles.at(-1).at<p.expiry) return p;
    const required=p.expiry-MINUTE;
    const candle=candles.find(c=>c.at===required);
    if(!candle && candles[0].at<=required) return p;
    const won=candle&&(p.side==="YES"?candle.close>=p.target:candle.close<p.target);
    const returnPaise=!candle?p.stakePaise:won?p.winReturnPaise:0;
    cashPaise+=returnPaise;realizedPaise+=returnPaise-p.stakePaise;changed=true;
    return {...p,status:!candle?"REFUNDED":won?"WON":"LOST",returnPaise,closePrice:candle?.close??null,settledAt:now};
  });
  return changed?{...wallet,cashPaise,realizedPaise,positions}:wallet;
}

export function refundExpiredEvents(wallet, now = Date.now()) {
  let cashPaise=wallet.cashPaise,changed=false;
  const positions=wallet.positions.map(p=>{
    if(p.status!=="OPEN" || now<p.expiry+24*60*MINUTE) return p;
    cashPaise+=p.stakePaise;changed=true;
    return {...p,status:"REFUNDED",returnPaise:p.stakePaise,closePrice:null,settledAt:now};
  });
  return changed?{...wallet,cashPaise,positions}:wallet;
}
