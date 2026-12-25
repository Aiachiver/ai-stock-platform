import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import API from "../services/api";
import {
  CLOSE_BUFFER_MS, TICKET_TTL_MS, eventWalletKey, readEventWallet, buildPriceEvents, parseStakePaise,
  demoMultiplierHundredths, demoReturnPaise, placeEvent, settleEvents, refundExpiredEvents, virtualRupees,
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

export default function CryptoEventPanel({username,asset,snapshot,quote,now}){
  const key=eventWalletKey(username);
  const [account,setAccount]=useState(()=>load(key));
  const [ticket,setTicket]=useState(null);
  const [stake,setStake]=useState("1");
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(null);
  const [tab,setTab]=useState("open");
  const [targetInput,setTargetInput]=useState("");
  const [expiryInput,setExpiryInput]=useState("");
  const dialogRef=useRef(null);
  const wallet=account.wallet;

  const commit=useCallback(async transform=>{
    const write=()=>{
      const current=readEventWallet(localStorage,key),next=transform(current);
      if(next!==current)localStorage.setItem(key,JSON.stringify(next));
      setAccount({wallet:next,error:""});
      return next;
    };
    return navigator.locks ? navigator.locks.request(key,write) : write();
  },[key]);

  useEffect(()=>{
    const sync=e=>{if(e.key===key||e.key===null)setAccount(load(key));};
    window.addEventListener("storage",sync);
    return()=>window.removeEventListener("storage",sync);
  },[key]);

  useEffect(()=>{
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

  const custom=useMemo(()=>{
    const expiry=customExpiry(expiryInput,now),target=Number(targetInput);
    return expiry&&Number.isFinite(target)&&target>0?{expiry,target}:null;
  },[expiryInput,targetInput,now]);
  const events=useMemo(()=>buildPriceEvents(snapshot,quote,asset.symbol,now,custom),[snapshot,quote,asset.symbol,now,custom]);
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

  return <div className="ce-workspace">
    <section className="ct-card ce-events" aria-label="Price event predictions">
      <div className="ce-heading">
        <div><h2>Price events</h2><p>Choose YES or NO on a fixed price at expiry.</p></div>
        <div className="ce-wallet"><span>Virtual balance</span><strong>{virtualRupees(wallet?.cashPaise)}</strong><small>Practice only · from ₹1</small></div>
      </div>
      {account.error&&<p role="alert" className="ce-error">{account.error}</p>}
      {notice&&<p role="status" className={notice.type==="error"?"ce-error":"ce-notice"}>{notice.text}</p>}
      {events.length?<div className="ce-event-grid">{events.map(m=>{
        const closed=m.expiry-now<=CLOSE_BUFFER_MS;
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
          <div className="ce-live"><span>Current {price(m.spot)}</span><span>{m.provider}</span></div>
          <div className="ce-actions">
            <button className="ce-yes" disabled={!wallet||wallet.cashPaise<100||closed} onClick={()=>openTicket(m,"YES")}><span>YES · ≥ target</span><strong>{multiplier(m.yesBps)}</strong></button>
            <button className="ce-no" disabled={!wallet||wallet.cashPaise<100||closed} onClick={()=>openTicket(m,"NO")}><span>NO · &lt; target</span><strong>{multiplier(m.noBps)}</strong></button>
          </div>
        </article>;
      })}</div>:<div className="ce-empty"><strong>Awaiting price events</strong><p>Recent, matching provider quotes and completed one-minute candles are required.</p></div>}
      <details className="ct-custom"><summary>Custom target</summary><div className="ct-custom-fields">
        <label>Target price (USD)<input type="number" min="0" step="any" value={targetInput} onChange={e=>setTargetInput(e.target.value)} placeholder="e.g. 50000"/></label>
        <label>Expiry (IST)<input type="time" value={expiryInput} onChange={e=>setExpiryInput(e.target.value)}/></label>
        <button onClick={()=>{setTargetInput("");setExpiryInput("");}}>Clear</button>
      </div>{custom&&custom.expiry-now>30*60_000&&<p className="ct-data-note">Choose an expiry within 30 minutes.</p>}</details>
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
