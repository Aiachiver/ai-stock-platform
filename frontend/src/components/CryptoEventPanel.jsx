import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import API from "../services/api";
import {
  CLOSE_BUFFER_MS, TICKET_TTL_MS, eventWalletKey, readEventWallet, buildPriceEvents, parseStakePaise,
  demoMultiplierHundredths, demoReturnPaise, placeEvent, settleEvents, refundExpiredEvents, virtualRupees, eventTargetPrice,
} from "../services/cryptoEvents";
import "./CryptoEventPanel.css";

const price = n => Number.isFinite(n) ? n.toLocaleString("en-US",{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:Math.abs(n)>=1?2:Math.abs(n)>=.01?6:8}) : "—";
const clock = ms => new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(ms)).toUpperCase()+" IST";
const symbolName = symbol => symbol.replace("-USD","");
const percent = bps => (bps/100).toFixed(1)+"%";
const multiplier = bps => ((demoMultiplierHundredths(bps) || 0)/100).toFixed(2)+"×";
function countdown(ms) {
  const seconds=Math.max(0,Math.floor(ms/1000));
  return String(Math.floor(seconds/60)).padStart(2,"0")+":"+String(seconds%60).padStart(2,"0");
}
function load(key) {
  if(!key)return {wallet:null,error:""};
  try { return {wallet:readEventWallet(localStorage,key),error:""}; }
  catch { return {wallet:null,error:"This browser could not read the practice wallet. Orders are paused to protect your balance."}; }
}
function customExpiry(value,now){
  if(!/^\d{2}:\d{2}$/.test(value))return null;
  const [hour,minute]=value.split(":").map(Number);
  if(hour>23||minute>59)return null;
  const offset=330*60_000;
  const date=new Date(now+offset);
  date.setUTCHours(hour,minute,0,0);
  let expiry=date.getTime()-offset;
  if(expiry<=now)expiry+=24*60*60_000;
  return expiry;
}

function expiryValue(now,minutes=5){
  const date=new Date(Math.ceil((now+minutes*60_000)/60_000)*60_000+330*60_000);
  return String(date.getUTCHours()).padStart(2,"0")+":"+String(date.getUTCMinutes()).padStart(2,"0");
}

export default function CryptoEventPanel({username,asset,snapshot,quote,now,loading=false,onRefresh}){
  const key=username?eventWalletKey(username):null;
  const [account,setAccount]=useState(()=>load(key));
  const [ticket,setTicket]=useState(null);
  const [stake,setStake]=useState("1");
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(null);
  const [tab,setTab]=useState("open");
  const [targetInput,setTargetInput]=useState("");
  const [expiryInput,setExpiryInput]=useState(()=>expiryValue(now));
  const [submitted,setSubmitted]=useState(null);
  const [formError,setFormError]=useState("");
  const dialogRef=useRef(null);
  const wallet=account.wallet;

  const commit=useCallback(async transform=>{
    if(!key)throw new Error("Waiting for your signed-in account.");
    const write=()=>{
      const current=readEventWallet(localStorage,key),next=transform(current);
      if(next!==current)localStorage.setItem(key,JSON.stringify(next));
      setAccount({wallet:next,error:""});
      return next;
    };
    return navigator.locks ? navigator.locks.request(key,write) : write();
  },[key]);

  useEffect(()=>{
    setAccount(load(key));
    if(!key)return;
    const sync=e=>{if(e.key===key||e.key===null)setAccount(load(key));};
    window.addEventListener("storage",sync);
    return()=>window.removeEventListener("storage",sync);
  },[key]);

  useEffect(()=>{
    if(!key)return;
    let active=true,running=false;
    async function settle(){
      if(running)return;
      running=true;
      try{
        const current=await commit(w=>refundExpiredEvents(w));
        const due=[...new Set(current.positions.filter(p=>p.status==="OPEN"&&Date.now()>=p.expiry+5000).map(p=>p.symbol))];
        for(const symbol of due){
          if(!active)break;
          try{
            const {data}=await API.get(`/intraday/${symbol}`,{timeout:15000});
            if(active)await commit(w=>settleEvents(w,symbol,data));
          }catch{/* Matching provider may be unavailable. Retry rather than guessing. */}
        }
      }catch{if(active)setAccount(load(key));}
      finally{running=false;}
    }
    settle();
    const timer=setInterval(settle,15000);
    return()=>{active=false;clearInterval(timer);};
  },[key,commit]);

  useEffect(()=>{
    if(!ticket)return;
    const previous=document.activeElement,dialog=dialogRef.current;
    dialog?.querySelector("input")?.focus();
    const keyboard=e=>{
      if(e.key==="Escape"&&!busy)setTicket(null);
      if(e.key!=="Tab"||!dialog)return;
      const controls=[...dialog.querySelectorAll("button:not(:disabled),input:not(:disabled)")];
      if(e.shiftKey&&document.activeElement===controls[0]){e.preventDefault();controls.at(-1)?.focus();}
      else if(!e.shiftKey&&document.activeElement===controls.at(-1)){e.preventDefault();controls[0]?.focus();}
    };
    document.addEventListener("keydown",keyboard);
    return()=>{document.removeEventListener("keydown",keyboard);if(previous?.isConnected)previous.focus();};
  },[ticket,busy]);

  useEffect(()=>{
    setTargetInput("");setExpiryInput(expiryValue(Date.now()));setSubmitted(null);setFormError("");
  },[asset.symbol]);
  const events=useMemo(()=>buildPriceEvents(snapshot,quote,asset.symbol,now,submitted?.symbol===asset.symbol?submitted:null),[snapshot,quote,asset.symbol,now,submitted]);
  const regularEvents=events.filter(m=>m.kind==="regular");
  const customResult=events.find(m=>m.kind==="custom");
  const snapshotAt=Date.parse(snapshot?.as_of);
  const usableDirection=snapshot?.symbol===asset.symbol && Number.isFinite(snapshotAt) && now-snapshotAt<=15*60_000 && now>=snapshotAt-5000;
  const horizons=usableDirection&&Array.isArray(snapshot.horizons)?snapshot.horizons.filter(h=>[5,10,15,20,25,30].includes(h.minutes)&&Number.isFinite(h.up_probability_pct)&&Number.isFinite(h.down_probability_pct)&&h.up_probability_pct>=0&&h.up_probability_pct<=100&&h.down_probability_pct>=0&&h.down_probability_pct<=100):[];
  function requestPrediction(e){
    e.preventDefault();
    const target=eventTargetPrice(Number(targetInput)),expiry=customExpiry(expiryInput,now);
    if(!target){setFormError("Enter a positive USD target price.");return;}
    if(!expiry||expiry-now<=CLOSE_BUFFER_MS||expiry-now>30*60_000){setFormError("Choose a future expiry within the next 30 minutes (IST).");return;}
    setFormError("");setSubmitted({symbol:asset.symbol,target,expiry});
  }
  const open=wallet?.positions.filter(p=>p.status==="OPEN")||[];
  const history=wallet?.positions.filter(p=>p.status!=="OPEN").slice().reverse()||[];
  const reserved=open.reduce((total,p)=>total+p.stakePaise,0);
  const stakePaise=parseStakePaise(stake);
  const ticketBps=ticket?(ticket.side==="YES"?ticket.market.yesBps:ticket.market.noBps):0;
  const winReturn=stakePaise==null?null:demoReturnPaise(stakePaise,ticketBps);
  const selectedRows=tab==="open"?open.slice().reverse():history;
  const ticketClosing=ticket&&(ticket.market.expiry-now<=CLOSE_BUFFER_MS||now-ticket.openedAt>TICKET_TTL_MS||quote?.provider!==ticket.market.provider);

  function openTicket(market,side){
    setNotice(null);setStake("1");setTicket({market,side,openedAt:Date.now()});
  }
  async function submit(){
    if(!ticket||busy||!wallet)return;
    setBusy(true);setNotice(null);
    try{
      await commit(w=>placeEvent(w,{market:ticket.market,side:ticket.side,stake,openedAt:ticket.openedAt,currentQuote:quote}));
      setTicket(null);setTab("open");setNotice({type:"success",text:"Practice position placed. Check Open positions for its result."});
    }catch(error){setNotice({type:"error",text:error.message||"Unable to save virtual position."});setTicket(null);}
    finally{setBusy(false);}
  }

  function renderEvent(m){
        const closed=m.expiry-now<=CLOSE_BUFFER_MS;
        const unavailable=m.indicative||!wallet||wallet.cashPaise<100||closed;
        const lean=m.lean==="NEUTRAL"?"No clear lean":`Model leans ${m.lean}`;
        return <article className="ce-event" key={m.id}>
          <div className="ce-event-meta"><span>{m.kind==="custom"?"Custom":"Price event"}</span><b>{closed?"Closing":countdown(m.expiry-now)+" left"}</b></div>
          <h3>{asset.name} at or above <span>{price(m.target)}</span>?</h3>
          <div className="ce-expiry">Expires {clock(m.expiry)}</div>
          <div className="ce-estimate">
            <div className="ce-estimate-title"><span>Model estimate</span><strong className={m.lean==="YES"?"cp-positive":m.lean==="NO"?"cp-negative":""}>{lean}</strong></div>
            <div className="ce-prob-bar" aria-label={`YES ${percent(m.yesBps)}, NO ${percent(m.noBps)}`}><div style={{width:percent(m.yesBps)}}/><div style={{width:percent(m.noBps)}}/></div>
            <div className="ce-prob-labels"><span>YES {percent(m.yesBps)}</span><span>NO {percent(m.noBps)}</span></div>
          </div>
          <div className="ce-expected"><span>Estimated expiry price</span><strong>{price(m.expected)}</strong></div>
          <div className="ce-live"><span>{m.indicative?"Reference":"Current"} {price(m.spot)}</span><span>{m.provider} · {clock(m.quote.at)}</span></div>
          {m.indicative&&<p className="ce-data-note">Delayed data · estimate only. Practice orders paused.</p>}
          <div className="ce-actions">
            <button className="ce-yes" disabled={unavailable} onClick={()=>openTicket(m,"YES")}><span>YES · ≥ target</span><strong>{multiplier(m.yesBps)}</strong></button>
            <button className="ce-no" disabled={unavailable} onClick={()=>openTicket(m,"NO")}><span>NO · &lt; target</span><strong>{multiplier(m.noBps)}</strong></button>
          </div>
        </article>;
  }

  return <div className="ce-workspace">
    <section className="ct-card ce-events" aria-label="Price event predictions">
      <div className="ce-heading">
        <div><h2>Crypto predictions</h2><p>Market direction, custom targets and virtual price events.</p></div>
        <div className="ce-wallet"><span>Virtual balance</span><strong>{key?virtualRupees(wallet?.cashPaise):"Loading…"}</strong><small>Practice only · from ₹1</small></div>
      </div>
      {account.error&&<p role="alert" className="ce-error">{account.error}</p>}
      {notice&&<p role="status" className={notice.type==="error"?"ce-error":"ce-notice"}>{notice.text}</p>}
      <div className="ce-direction">
        <div className="ce-section-title"><div><h3>Market direction</h3><p>{asset.ticker} forecast over the next 5–30 minutes</p></div>{snapshot?.data_source&&usableDirection&&<small>{snapshot.data_source} · {clock(snapshotAt)}</small>}</div>
        {horizons.length?<div className="ce-horizon-grid">{horizons.map(h=><article className="ce-horizon" key={h.minutes}>
          <div className="ce-horizon-title"><strong>{h.minutes} min</strong><span>{h.up_probability_pct>=60?"Up bias":h.down_probability_pct>=60?"Down bias":"Wait"}</span></div>
          <div className="ce-prob-bar" aria-label={`Up ${h.up_probability_pct}%, Down ${h.down_probability_pct}%`}><div style={{width:h.up_probability_pct+"%"}}/><div style={{width:h.down_probability_pct+"%"}}/></div>
          <div className="ce-prob-labels"><span>UP {h.up_probability_pct}%</span><span>DOWN {h.down_probability_pct}%</span></div>
        </article>)}</div>:<div className="ce-empty" role="status"><strong>{loading?"Loading direction forecast…":"Directional forecast unavailable"}</strong><p>Waiting for recent market data.</p></div>}
        <p className="ce-data-note">Technical scores, not calibrated probabilities or guaranteed signals.</p>
      </div>
      <section className="ce-custom" aria-label="Custom price prediction" id="custom-crypto-prediction">
        <div className="ce-section-title"><div><h3>Custom price prediction</h3><p>Will {asset.name} reach or exceed your target at a specific time?</p></div></div>
        <form className="ce-custom-form" onSubmit={requestPrediction}>
          <label>Target price (USD)<input aria-label="Target price (USD)" type="number" min="0" step="any" value={targetInput} onChange={e=>setTargetInput(e.target.value)} placeholder={quote?.price?String(eventTargetPrice(quote.price)):"Enter target price"} required/></label>
          <label>Expiry time (IST)<input aria-label="Expiry time (IST)" type="time" value={expiryInput} onChange={e=>setExpiryInput(e.target.value)} required/></label>
          <button className="ce-predict-button" type="submit">Get prediction</button>
        </form>
        <div className="ce-custom-tools"><div className="ce-presets">{[5,10,15].map(m=><button type="button" key={m} onClick={()=>setExpiryInput(expiryValue(now,m))}>{m} min</button>)}</div>{quote?.price>0&&<button className="ce-use-price" type="button" onClick={()=>setTargetInput(String(eventTargetPrice(quote.price)))}>Use current reference price</button>}</div>
        {formError&&<p className="ce-error" role="alert">{formError}</p>}
        {submitted?.symbol===asset.symbol&&(customResult?<div className="ce-custom-result" aria-label="Custom prediction result">{renderEvent(customResult)}</div>:<div className="ce-empty" role="status"><strong>{submitted.expiry<=now?"Custom prediction expired":`Target ${price(submitted.target)} · ${clock(submitted.expiry)}`}</strong><p>{submitted.expiry<=now?"Select a new time to get another prediction.":"Waiting for recent matching market data to calculate the estimate. Your target and expiry are saved for this view."}</p>{submitted.expiry>now&&onRefresh&&<button className="ce-use-price" type="button" onClick={onRefresh}>Refresh market data</button>}</div>)}
      </section>
      <div className="ce-section-title"><div><h3>Upcoming price events</h3><p>Fixed targets with virtual positions from ₹1.</p></div></div>
      {regularEvents.length?<div className="ce-event-grid">{regularEvents.map(renderEvent)}</div>:<div className="ce-empty" role="status"><strong>{loading?"Loading price events…":"Price events unavailable"}</strong><p>Recent, matching provider quotes and completed one-minute candles are required.</p>{onRefresh&&<button className="ce-use-price" type="button" onClick={onRefresh}>Refresh market data</button>}</div>}
      <p className="ce-disclaimer">Virtual ₹ only. Estimates use recent minute returns and volatility; they are unvalidated, not market odds or a reliable edge. Multipliers are illustrative practice returns, locked at entry. No real deposits, withdrawals or payouts.</p>
    </section>

    <section className="ct-card ce-portfolio" aria-label="Practice positions">
      <div className="ce-heading"><div><h2>Your positions</h2><p>Settles from the matching provider’s completed candle.</p></div><div className="ce-metrics"><div><span>Open stakes</span><strong>{virtualRupees(reserved)}</strong></div><div><span>Realized P&amp;L</span><strong className={(wallet?.realizedPaise??0)>=0?"cp-positive":"cp-negative"}>{virtualRupees(wallet?.realizedPaise)}</strong></div></div></div>
      <div className="ce-tabs">{[["open","Open positions",open.length],["history","Results",history.length]].map(([id,label,count])=><button key={id} aria-pressed={tab===id} onClick={()=>setTab(id)}>{label} <span>{count}</span></button>)}</div>
      {selectedRows.length?<div className="ce-table-wrap"><table><thead><tr><th>Asset / side</th><th>Target</th><th>Expiry</th><th>Virtual stake</th><th>{tab==="open"?"If correct":"Returned"}</th><th>Result</th></tr></thead><tbody>
        {selectedRows.map(p=><tr key={p.id}><td><strong>{symbolName(p.symbol)}</strong> <span className={p.side==="YES"?"cp-positive":"cp-negative"}>{p.side}</span></td><td>{price(p.target)}</td><td>{clock(p.expiry)}</td><td>{virtualRupees(p.stakePaise)}</td><td>{virtualRupees(tab==="open"?p.winReturnPaise:p.returnPaise)}</td><td><span className={p.status==="WON"?"cp-positive":p.status==="LOST"?"cp-negative":""}>{p.status==="OPEN"?(p.expiry<=now?"Awaiting candle":"Open"):p.status}</span>{p.closePrice!=null&&<small>{price(p.closePrice)}</small>}</td></tr>)}
      </tbody></table></div>:<div className="ce-empty"><strong>{tab==="open"?"No open positions":"No results yet"}</strong><p>{tab==="open"?"Choose a price event to practice.":"Completed events will appear here."}</p></div>}
    </section>
    {ticket&&<div className="cp-overlay" role="dialog" aria-modal="true" aria-labelledby="event-dialog-title">
      <div className="crypto-paper ce-dialog" ref={dialogRef}>
        <div className="cp-header"><h3 id="event-dialog-title">Practice {ticket.side}</h3><span className="cp-pill">Virtual INR</span></div>
        <p>{symbolName(ticket.market.symbol)} {ticket.side==="YES"?"at or above":"below"} <strong>{price(ticket.market.target)}</strong> at {clock(ticket.market.expiry)}.</p>
        <div className="ce-ticket-quote"><div><span>Model estimate</span><strong>{percent(ticketBps)}</strong></div><div><span>Practice multiplier</span><strong>{multiplier(ticketBps)}</strong></div></div>
        <label htmlFor="ce-stake">Virtual stake (₹)</label><div className="cp-amount-field"><span>₹</span><input id="ce-stake" type="number" min="1" step=".01" value={stake} onChange={e=>setStake(e.target.value)}/></div>
        <div className="ce-presets">{[1,5,10,50].map(v=><button key={v} onClick={()=>setStake(String(v))}>₹{v}</button>)}</div>
        <dl className="cp-order-summary"><div><dt>Available balance</dt><dd>{virtualRupees(wallet?.cashPaise)}</dd></div><div><dt>Total if correct</dt><dd className="cp-positive">{virtualRupees(winReturn)}</dd></div><div><dt>Net gain if correct</dt><dd>{winReturn==null||stakePaise==null?"—":virtualRupees(winReturn-stakePaise)}</dd></div><div><dt>Returned if incorrect</dt><dd>₹0.00</dd></div></dl>
        <p className="ce-ticket-note">{ticketClosing?"The event or ticket quote expired. Cancel and open a new one.":stakePaise==null?"Enter at least ₹1.":stakePaise>(wallet?.cashPaise??0)?"Not enough virtual balance.":"Practice quote locked for up to 60 seconds. Missing settlement data is refunded rather than guessed."}</p>
        <div className="cp-actions"><button onClick={()=>setTicket(null)} disabled={busy}>Cancel</button><button className={ticket.side==="YES"?"cp-buy":"cp-sell"} disabled={busy||ticketClosing||stakePaise==null||!wallet||stakePaise>wallet.cashPaise||winReturn==null} onClick={submit}>{busy?"Saving…":"Place virtual position"}</button></div>
      </div>
    </div>}
  </div>;
}
