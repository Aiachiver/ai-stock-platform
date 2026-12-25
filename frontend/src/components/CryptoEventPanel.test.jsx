import React from "react";
import {afterEach,beforeEach,describe,it,expect,vi} from "vitest";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import CryptoEventPanel from "./CryptoEventPanel";
import {eventWalletKey} from "../services/cryptoEvents";
vi.mock("../services/api",()=>({default:{get:vi.fn()}}));
describe("price-event interface",()=>{
 beforeEach(()=>localStorage.clear());
 afterEach(cleanup);
 it("offers a ₹1 minimum stake and saves an open position",async()=>{
  const now=Date.now(),minute=60000,base=Math.floor(now/minute)*minute;
  const asset={symbol:"BTC-USD",name:"Bitcoin",ticker:"BTC"},provider="Binance Spot";
  const quote={symbol:asset.symbol,provider,price:50000,at:now,live:true};
  const snapshot={symbol:asset.symbol,data_source:provider,candles:Array.from({length:80},(_,i)=>({time:new Date(base-(80-i)*minute).toISOString(),close:50000+Math.sin(i)*10}))};
  render(<CryptoEventPanel username="test" asset={asset} snapshot={snapshot} quote={quote} now={now}/>);
  const button=screen.getAllByRole("button",{name:/YES ·/}).find(b=>!b.disabled);
  expect(button).toBeTruthy();
  fireEvent.click(button);
  expect(screen.getByLabelText("Virtual stake (₹)").value).toBe("1");
  fireEvent.click(screen.getByRole("button",{name:"Place virtual position"}));
  await waitFor(()=>expect(JSON.parse(localStorage.getItem(eventWalletKey("test")))?.cashPaise).toBe(999900));
  expect(screen.getByText("Practice position placed. Check Open positions for its result.")).toBeTruthy();
  expect(screen.getByRole("button",{name:/Open positions 1/})).toBeTruthy();
 });
});
