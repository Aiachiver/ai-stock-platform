"""Pure portfolio accounting and quote-aware valuation helpers."""
from __future__ import annotations


def _normalize_symbol(symbol: str) -> str:
    return str(symbol or "").strip().upper()


def calculate_user_positions(trades):
    """Calculate remaining weighted-average cost basis and realized P/L."""
    positions = {}
    realized_profit = 0.0

    for trade in trades:
        quantity = int(getattr(trade, "quantity", None) or 1)
        if quantity <= 0:
            continue
        symbol = _normalize_symbol(trade.symbol)
        position = positions.setdefault(symbol, {"quantity": 0, "total_cost": 0.0})
        price = float(trade.price)

        if trade.type == "BUY":
            position["quantity"] += quantity
            position["total_cost"] += price * quantity
        elif trade.type == "SELL" and position["quantity"] > 0:
            sell_quantity = min(quantity, position["quantity"])
            average_price = position["total_cost"] / position["quantity"]
            realized_profit += (price - average_price) * sell_quantity
            position["quantity"] -= sell_quantity
            position["total_cost"] -= average_price * sell_quantity

    return positions, realized_profit


def get_portfolio_snapshot(trades, price_lookup):
    """Return account totals without silently dropping unpriced holdings."""
    positions, realized_profit = calculate_user_positions(trades)
    invested = current_value = unrealized_profit = 0.0
    total_holdings = 0
    unpriced_symbols = []

    for symbol, position in positions.items():
        quantity = position["quantity"]
        if quantity <= 0:
            continue

        total_holdings += quantity
        invested += position["total_cost"]
        current_price = price_lookup(symbol)
        if current_price is None:
            unpriced_symbols.append(symbol)
            continue

        market_value = float(current_price) * quantity
        current_value += market_value
        unrealized_profit += market_value - position["total_cost"]

    valuation_complete = not unpriced_symbols
    return {
        "positions": positions,
        "realized_profit": realized_profit,
        "invested": invested,
        "current_value": current_value if valuation_complete else None,
        "unrealized_profit": unrealized_profit if valuation_complete else None,
        "total_profit": realized_profit + unrealized_profit if valuation_complete else None,
        "holdings": total_holdings,
        "valuation_complete": valuation_complete,
        "unpriced_symbols": unpriced_symbols,
    }


def build_portfolio_summary(user, trades, price_lookup):
    """Build dashboard data while explicitly marking incomplete market valuation."""
    positions, realized_profit = calculate_user_positions(trades)
    invested = current_value = unrealized_profit = 0.0
    total_holdings = 0
    open_positions = []
    chart = []
    unpriced_symbols = []

    for symbol, position in positions.items():
        quantity = position["quantity"]
        if quantity <= 0:
            continue

        cost = float(position["total_cost"])
        average_price = cost / quantity
        invested += cost
        total_holdings += quantity
        current_price = price_lookup(symbol)

        if current_price is None:
            unpriced_symbols.append(symbol)
            open_positions.append({
                "symbol": symbol,
                "quantity": quantity,
                "average_price": round(average_price, 2),
                "current_price": None,
                "current_value": None,
                "invested": round(cost, 2),
                "profit": None,
                "profit_percent": None,
                "valuation_status": "unavailable",
            })
            continue

        market_value = float(current_price) * quantity
        profit = market_value - cost
        current_value += market_value
        unrealized_profit += profit

        open_positions.append({
            "symbol": symbol,
            "quantity": quantity,
            "average_price": round(average_price, 2),
            "current_price": round(float(current_price), 2),
            "current_value": round(market_value, 2),
            "invested": round(cost, 2),
            "profit": round(profit, 2),
            "profit_percent": round(profit / cost * 100, 2) if cost > 0 else 0,
            "valuation_status": "available",
        })
        chart.append({
            "symbol": symbol,
            "invested": round(cost, 2),
            "current_value": round(market_value, 2),
            "profit": round(profit, 2),
        })

    valuation_complete = not unpriced_symbols
    if not valuation_complete:
        # A partial total can look like a complete account value or P/L figure.
        # Hide aggregate valuation and charts until every open holding is priced.
        chart = []

    total_profit = realized_profit + unrealized_profit if valuation_complete else None
    return {
        "details": {
            "balance": round(float(user.balance), 2),
            "holdings": total_holdings,
            "invested": round(invested, 2),
            "current": round(current_value, 2) if valuation_complete else None,
            "average_price": round(invested / total_holdings, 2) if total_holdings else 0,
            "realized_profit": round(realized_profit, 2),
            "unrealized_profit": round(unrealized_profit, 2) if valuation_complete else None,
            "profit": round(total_profit, 2) if total_profit is not None else None,
            "valuation_complete": valuation_complete,
            "unpriced_symbols": unpriced_symbols,
        },
        "positions": open_positions,
        "chart": chart,
    }
