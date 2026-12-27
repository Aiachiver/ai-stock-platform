import {describe,it,expect} from "vitest";
import {buildPriceEvents, newEventWallet, placeEvent, settleEvents, refundExpiredEvents, parseStakePaise, demoMultiplierHundredths, demoReturnPaise} from "./cryptoEvents";
const minute=60000, now=1800000000000+2*minute;
const symbol="BTC-USD",provider="Binance Spot";
const quote={symbol,provider,price:50000,at:now,live:true,source:"Binance Spot"};
const candles=Array.from({length:75},(_,i)=>({time:new Date(now-(75-i)*minute).toISOString(),close:50000+Math.sin(i)*20}));
const snapshot={symbol,data_source:provider,candles,is_live:false};
const events=()=>buildPriceEvents(snapshot,quote,symbol,now);
const sample=()=>({...events()[0],yesBps:7000,noBps:3000});

describe("virtual INR price events",()=>{
  it("generates expiry-specific targets from completed candles and preserves them as quote changes",()=>{
    const a=events(),b=buildPriceEvents(snapshot,{...quote,price:51000,at:now+1000},symbol,now+1000);
    expect(a).toHaveLength(3);
    expect(a[0].target).toBe(Number(a[0].target.toFixed(2)));
    expect(b.map(m=>m.target)).toEqual(a.map(m=>m.target));
    expect(b[0].lean).toBe("YES");
    expect(a[0].yesBps+a[0].noBps).toBe(10000);
    expect(buildPriceEvents(snapshot,{...quote,provider:"Yahoo Finance fallback"},symbol,now)).toEqual([]);
    expect(buildPriceEvents({...snapshot,candles:[]},quote,symbol,now)).toEqual([]);
  });
  it("returns a clearly indicative custom estimate for recently delayed data, never an order",()=>{
    const delayedNow=now+8*minute, custom={target:50123.45,expiry:delayedNow+5*minute};
    const result=buildPriceEvents(snapshot,quote,symbol,delayedNow,custom).find(m=>m.kind==="custom");
    expect(result.target).toBe(custom.target);
    expect(result.indicative).toBe(true);
    expect(result.yesBps+result.noBps).toBe(10000);
    expect(()=>placeEvent(newEventWallet(),{market:result,side:"YES",stake:"1",now:delayedNow})).toThrow();
    expect(buildPriceEvents(snapshot,quote,symbol,now+16*minute,custom)).toEqual([]);
  });
  it("allows ₹1 and locks an illustrative 1.42x/3.33x return, without using the USD wallet",()=>{
    const w=newEventWallet(), m=sample();
    expect(parseStakePaise("1")).toBe(100);
    expect(parseStakePaise(".50")).toBeNull();
    expect(demoMultiplierHundredths(7000)).toBe(142);
    expect(demoMultiplierHundredths(3000)).toBe(333);
    expect(demoReturnPaise(100,7000)).toBe(142);
    const next=placeEvent(w,{market:m,side:"YES",stake:"1",now});
    expect(w.cashPaise).toBe(1000000);
    expect(next.cashPaise).toBe(999900);
    expect(next.positions[0].winReturnPaise).toBe(142);
    expect(()=>placeEvent(w,{market:m,side:"YES",stake:"0.99",now})).toThrow(/Minimum/);
    expect(()=>placeEvent(w,{market:m,side:"NO",stake:"10001",now})).toThrow(/balance/);
  });
  it("rejects expired tickets and stale or changed market providers",()=>{
    const w=newEventWallet(),m=sample();
    expect(()=>placeEvent(w,{market:m,side:"YES",stake:"1",now:now+16000})).toThrow(/quote/);
    expect(()=>placeEvent(w,{market:m,side:"YES",stake:"1",openedAt:now,now:now+61000,currentQuote:{...quote,at:now+61000}})).toThrow(/quote/);
    expect(()=>placeEvent(w,{market:m,side:"YES",stake:"1",openedAt:now,now:now+1000,currentQuote:{...quote,provider:"Yahoo Finance fallback"}})).toThrow(/quote/);
  });
  it("settles from the same provider's completed candle once; equality belongs to YES",()=>{
    const m=sample(), w=placeEvent(newEventWallet(),{market:m,side:"YES",stake:"1",now});
    const due={symbol,data_source:provider,candles:[{time:new Date(m.expiry-minute).toISOString(),close:m.target},{time:new Date(m.expiry).toISOString(),close:m.target-100}]};
    expect(settleEvents(w,symbol,due,m.expiry)).toBe(w);
    expect(settleEvents(w,symbol,{...due,data_source:"Yahoo Finance fallback"},m.expiry+6000)).toBe(w);
    const result=settleEvents(w,symbol,due,m.expiry+6000);
    expect(result.cashPaise).toBe(1000042);
    expect(result.realizedPaise).toBe(42);
    expect(result.positions[0].status).toBe("WON");
    expect(settleEvents(result,symbol,due,m.expiry+9000)).toBe(result);
    const no=placeEvent(newEventWallet(),{market:m,side:"NO",stake:"1",now});
    expect(settleEvents(no,symbol,due,m.expiry+6000).positions[0].status).toBe("LOST");
  });
  it("refunds unavailable settlement data instead of guessing",()=>{
    const m=sample(),w=placeEvent(newEventWallet(),{market:m,side:"NO",stake:"1",now});
    const due={symbol,data_source:provider,candles:[{time:new Date(m.expiry).toISOString(),close:m.target}]};
    const refunded=settleEvents(w,symbol,due,m.expiry+6000);
    expect(refunded.cashPaise).toBe(1000000);
    expect(refunded.positions[0].status).toBe("REFUNDED");
    expect(refundExpiredEvents(w,m.expiry+24*60*minute).cashPaise).toBe(1000000);
  });
});
