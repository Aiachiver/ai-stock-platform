"""Best-effort market quote retrieval with independent provider fallbacks.

Yahoo Finance can intermittently fail individual quote/history requests. A
failed intraday request must not hide a valid daily or fast-info price.
"""
import math

import yfinance as yf


def _number(value):
    try:
        if value is None:
            return None
        result = float(value)
        return result if math.isfinite(result) else None
    except (TypeError, ValueError):
        return None


def _frame_columns(frame):
    """Normalize yfinance single- and multi-level OHLCV column layouts."""
    if getattr(frame.columns, "nlevels", 1) > 1:
        required = {"Open", "High", "Low", "Close"}
        levels = [
            frame.columns.get_level_values(level)
            for level in range(frame.columns.nlevels)
        ]
        matching = next(
            (level for level in levels if required.issubset(set(level))),
            None,
        )
        if matching is None:
            return frame.iloc[0:0]
        frame = frame.copy()
        frame.columns = matching
    return frame


def _safe_history(ticker, period, interval):
    """Return a usable history frame, or None when this provider call fails."""
    try:
        frame = ticker.history(
            period=period,
            interval=interval,
            auto_adjust=False,
        )
        if frame is None or frame.empty:
            return None
        frame = _frame_columns(frame)
        required = {"Open", "High", "Low", "Close"}
        if not required.issubset(frame.columns):
            return None
        return frame
    except Exception as exc:
        print(f"YAHOO {interval} QUOTE HISTORY UNAVAILABLE: {exc}")
        return None


def get_stock_price(symbol: str):
    """Fast price-only lookup for paper orders and portfolio valuation."""
    ticker = yf.Ticker(symbol)
    try:
        fast = ticker.fast_info or {}
        price = _number(fast.get("last_price"))
        if price is not None and price > 0:
            return price
    except Exception as exc:
        print(f"YAHOO FAST PRICE UNAVAILABLE ({symbol}): {exc}")

    for period, interval in (("1d", "5m"), ("5d", "1d")):
        frame = _safe_history(ticker, period, interval)
        if frame is None or frame.empty:
            continue
        price = _number(frame["Close"].iloc[-1])
        if price is not None and price > 0:
            return price
    return None


def get_stock_quote(symbol: str):
    """Best-effort Yahoo Finance snapshot; values may be delayed."""
    ticker = yf.Ticker(symbol)
    try:
        fast = ticker.fast_info or {}
    except Exception as exc:
        print(f"YAHOO FAST INFO UNAVAILABLE ({symbol}): {exc}")
        fast = {}

    # Keep these requests independent: an intraday outage should not discard
    # a valid daily close, and either history request may fail independently.
    daily = _safe_history(ticker, "5d", "1d")
    intraday = _safe_history(ticker, "1d", "5m")

    latest_intraday = intraday.iloc[-1] if intraday is not None else None
    latest_daily = daily.iloc[-1] if daily is not None else None
    price = _number(latest_intraday["Close"]) if latest_intraday is not None else None
    if price is None and latest_daily is not None:
        price = _number(latest_daily["Close"])
    if price is None:
        try:
            price = _number(fast.get("last_price"))
        except Exception:
            price = None
    if price is None or price <= 0:
        return {"symbol": symbol, "error": "Market data is currently unavailable"}

    try:
        previous_close = _number(fast.get("previous_close"))
        open_price = _number(fast.get("open"))
        day_high = _number(fast.get("day_high"))
        day_low = _number(fast.get("day_low"))
        currency = fast.get("currency")
        market_cap = _number(fast.get("market_cap"))
    except Exception:
        previous_close = open_price = day_high = day_low = market_cap = None
        currency = None

    if previous_close is None and daily is not None and len(daily) >= 2:
        previous_close = _number(daily["Close"].iloc[-2])

    if latest_intraday is not None:
        open_price = open_price or _number(latest_intraday.get("Open"))
        highs = [_number(value) for value in intraday["High"].tolist()]
        lows = [_number(value) for value in intraday["Low"].tolist()]
        day_high = max([value for value in [day_high, *highs] if value is not None], default=None)
        day_low = min([value for value in [day_low, *lows] if value is not None], default=None)

    if latest_daily is not None:
        open_price = open_price or _number(latest_daily.get("Open"))
        day_high = day_high if day_high is not None else _number(latest_daily.get("High"))
        day_low = day_low if day_low is not None else _number(latest_daily.get("Low"))

    # Company metadata is optional and must never make a usable price fail.
    try:
        info = ticker.info or {}
    except Exception as exc:
        print(f"YAHOO COMPANY INFO UNAVAILABLE ({symbol}): {exc}")
        info = {}

    trailing_pe = _number(info.get("trailingPE"))
    market_cap = market_cap or _number(info.get("marketCap"))
    change = price - previous_close if previous_close is not None else None
    change_percent = change / previous_close * 100 if change is not None and previous_close else None
    as_of = (
        str(intraday.index[-1]) if intraday is not None
        else str(daily.index[-1]) if daily is not None
        else None
    )

    return {
        "symbol": symbol,
        "company_name": info.get("shortName") or info.get("longName") or symbol,
        "price": round(price, 2),
        "previous_close": round(previous_close, 2) if previous_close is not None else None,
        "change": round(change, 2) if change is not None else None,
        "change_percent": round(change_percent, 2) if change_percent is not None else None,
        "open": round(open_price, 2) if open_price is not None else None,
        "day_high": round(day_high, 2) if day_high is not None else None,
        "day_low": round(day_low, 2) if day_low is not None else None,
        "market_cap": market_cap,
        "trailing_pe": round(trailing_pe, 2) if trailing_pe is not None else None,
        "currency": info.get("currency") or currency or "USD",
        "exchange": info.get("exchange") or info.get("fullExchangeName"),
        "as_of": as_of,
        "data_source": "Yahoo Finance via yfinance",
        "data_note": "Market data may be delayed; not an exchange-grade real-time feed.",
    }
