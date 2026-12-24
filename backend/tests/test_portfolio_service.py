"""Regression tests for portfolio cost basis and partial market-data outages."""
import unittest
from types import SimpleNamespace

from services.portfolio_service import (
    build_portfolio_summary,
    calculate_user_positions,
    get_portfolio_snapshot,
)


def trade(symbol, side, quantity, price):
    return SimpleNamespace(symbol=symbol, type=side, quantity=quantity, price=price)


class PortfolioServiceTests(unittest.TestCase):
    def test_weighted_average_cost_and_realized_profit(self):
        trades = [
            trade("AAPL", "BUY", 10, 100),
            trade("AAPL", "BUY", 10, 120),
            trade("AAPL", "SELL", 5, 130),
        ]

        positions, realized = calculate_user_positions(trades)

        self.assertEqual(positions["AAPL"]["quantity"], 15)
        self.assertAlmostEqual(positions["AAPL"]["total_cost"], 1650)
        self.assertAlmostEqual(realized, 100)

    def test_complete_valuation_calculates_portfolio_totals(self):
        user = SimpleNamespace(balance=5000)
        trades = [
            trade("AAPL", "BUY", 10, 100),
            trade("AAPL", "BUY", 10, 120),
            trade("AAPL", "SELL", 5, 130),
        ]

        summary = build_portfolio_summary(user, trades, lambda symbol: 120)

        self.assertTrue(summary["details"]["valuation_complete"])
        self.assertEqual(summary["details"]["holdings"], 15)
        self.assertEqual(summary["details"]["invested"], 1650)
        self.assertEqual(summary["details"]["current"], 1800)
        self.assertEqual(summary["details"]["realized_profit"], 100)
        self.assertEqual(summary["details"]["unrealized_profit"], 150)
        self.assertEqual(summary["details"]["profit"], 250)

    def test_missing_quote_preserves_position_and_withholds_partial_totals(self):
        user = SimpleNamespace(balance=5000)
        trades = [
            trade("AAPL", "BUY", 10, 100),
            trade("MSFT", "BUY", 2, 200),
        ]

        summary = build_portfolio_summary(
            user, trades, lambda symbol: 110 if symbol == "AAPL" else None
        )

        self.assertFalse(summary["details"]["valuation_complete"])
        self.assertEqual(summary["details"]["holdings"], 12)
        self.assertEqual(summary["details"]["invested"], 1400)
        self.assertIsNone(summary["details"]["current"])
        self.assertIsNone(summary["details"]["unrealized_profit"])
        self.assertIsNone(summary["details"]["profit"])
        self.assertEqual(summary["details"]["unpriced_symbols"], ["MSFT"])
        self.assertEqual(len(summary["positions"]), 2)
        self.assertIsNone(summary["positions"][1]["current_price"])
        self.assertEqual(summary["chart"], [])

    def test_snapshot_does_not_drop_unpriced_holdings(self):
        trades = [
            trade("AAPL", "BUY", 3, 100),
            trade("MSFT", "BUY", 2, 200),
        ]

        snapshot = get_portfolio_snapshot(
            trades, lambda symbol: 110 if symbol == "AAPL" else None
        )

        self.assertEqual(snapshot["holdings"], 5)
        self.assertEqual(snapshot["invested"], 700)
        self.assertFalse(snapshot["valuation_complete"])
        self.assertIsNone(snapshot["current_value"])
        self.assertIsNone(snapshot["total_profit"])


if __name__ == "__main__":
    unittest.main()
