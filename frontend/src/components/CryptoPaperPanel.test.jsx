import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CryptoPaperPanel from "./CryptoPaperPanel";
import { walletKey } from "../services/cryptoPaper";

vi.mock("../services/api", () => ({ default: { get: vi.fn() } }));
const username = "paper-tester";
const asset = {symbol:"BTC-USD", ticker:"BTC", name:"Bitcoin"};

describe("crypto paper panel", () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);
  it("fills and persists a fractional buy, then supports a sale", async () => {
    const now = Date.now();
    const quote = {symbol:asset.symbol, price:100000, at:now, live:true, source:"Binance Spot"};
    render(<CryptoPaperPanel username={username} asset={asset} quote={quote} now={now} clearPrediction={()=>{}}/>);
    fireEvent.click(screen.getByRole("button", {name:"BTC", exact:true}));
    fireEvent.change(screen.getByLabelText("Quantity (BTC)"), {target:{value:"0.01"}});
    fireEvent.click(screen.getByRole("button",{name:"Buy BTC"}));
    fireEvent.click(screen.getByRole("button",{name:"Confirm paper order"}));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(walletKey(username)))?.cashCents).toBe(900000));
    expect(screen.getByRole("status").textContent).toMatch(/BUY order filled/);
    fireEvent.click(screen.getByRole("button",{name:"Sell BTC"}));
    fireEvent.click(screen.getByRole("button",{name:"Confirm paper order"}));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(walletKey(username)))?.cashCents).toBe(1000000));
    expect(JSON.parse(localStorage.getItem(walletKey(username))).holdings[asset.symbol].units).toBe(0);
  });
  it("accepts the simpler USD input and provides portfolio tabs", async () => {
    const now = Date.now();
    const quote = {symbol:asset.symbol, price:100000, at:now, live:true, source:"Binance Spot"};
    render(<CryptoPaperPanel username={username} asset={asset} quote={quote} now={now} clearPrediction={()=>{}}/>);
    fireEvent.change(screen.getByLabelText("Order amount (USD)"), {target:{value:"250"}});
    fireEvent.click(screen.getByRole("button",{name:"Buy BTC"}));
    fireEvent.click(screen.getByRole("button",{name:"Confirm paper order"}));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(walletKey(username)))?.cashCents).toBe(975000));
    fireEvent.click(screen.getByRole("button",{name:/History/}));
    expect(screen.getByText("Filled")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:/Open predictions/}));
    expect(screen.getByText("No open predictions")).toBeTruthy();
  });
  it("allows a paper YES position and debits only virtual cash", async () => {
    const now = Date.now();
    render(<CryptoPaperPanel username={username} asset={asset} now={now} quote={null} clearPrediction={()=>{}}
      predictionIntent={{symbol:asset.symbol,side:"YES",target:105000,expiry:Math.ceil(now/60000)*60000+300000}}/>);
    fireEvent.click(await screen.findByRole("button",{name:"Confirm paper order"}));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(walletKey(username)))?.cashCents).toBe(999000));
    expect(JSON.parse(localStorage.getItem(walletKey(username))).predictions[0].status).toBe("OPEN");
  });
  it("disables market buying when quotes are unavailable", () => {
    render(<CryptoPaperPanel username={username} asset={asset} now={Date.now()} quote={null} clearPrediction={()=>{}}/>);
    expect(screen.getByRole("button",{name:"Buy BTC"}).disabled).toBe(true);
    expect(screen.getByRole("button",{name:"Sell BTC"}).disabled).toBe(true);
  });
});
