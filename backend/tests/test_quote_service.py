"""Regression tests for resilient Yahoo quote fallbacks."""
import unittest
from unittest.mock import patch

import pandas as pd

from services.quote_service import get_stock_price, get_stock_quote


class FakeTicker:
    def __init__(self, fast_info=None, history_by_interval=None):
        self.fast_info = fast_info or {}
        self.history_by_interval = history_by_interval or {}
        self.info = {}

    def history(self, period, interval, auto_adjust=False):
        result = self.history_by_interval.get(interval)
        if isinstance(result, Exception):
            raise result
        return result


class QuoteServiceTests(unittest.TestCase):
    def test_daily_close_is_used_when_intraday_history_fails(self):
        daily = pd.DataFrame(
            {
                "Open": [98.0, 100.0],
                "High": [100.0, 103.0],
                "Low": [97.0, 99.0],
                "Close": [99.0, 102.0],
            },
            index=pd.to_datetime(["2026-12-22", "2026-12-23"]),
        )
        ticker = FakeTicker(
            history_by_interval={
                "1d": daily,
                "5m": RuntimeError("Yahoo intraday endpoint unavailable"),
            }
        )

        with patch("services.quote_service.yf.Ticker", return_value=ticker):
            quote = get_stock_quote("AAPL")

        self.assertEqual(quote["price"], 102.0)
        self.assertEqual(quote["previous_close"], 99.0)
        self.assertEqual(quote["change"], 3.0)
        self.assertEqual(quote["day_high"], 103.0)
        self.assertEqual(quote["day_low"], 99.0)

    def test_fast_info_is_used_when_both_history_calls_fail(self):
        ticker = FakeTicker(
            fast_info={"last_price": 55.0, "previous_close": 54.0, "currency": "USD"},
            history_by_interval={
                "1d": RuntimeError("daily endpoint unavailable"),
                "5m": RuntimeError("intraday endpoint unavailable"),
            },
        )

        with patch("services.quote_service.yf.Ticker", return_value=ticker):
            quote = get_stock_quote("MSFT")

        self.assertEqual(quote["price"], 55.0)
        self.assertEqual(quote["previous_close"], 54.0)
        self.assertEqual(quote["change"], 1.0)

    def test_returns_unavailable_when_no_valid_price_exists(self):
        ticker = FakeTicker(
            history_by_interval={
                "1d": RuntimeError("daily endpoint unavailable"),
                "5m": RuntimeError("intraday endpoint unavailable"),
            }
        )

        with patch("services.quote_service.yf.Ticker", return_value=ticker):
            quote = get_stock_quote("INVALID")

        self.assertIn("error", quote)
        self.assertIsNone(quote.get("price"))

    def test_price_only_lookup_uses_fast_info_without_company_metadata(self):
        ticker = FakeTicker(
            fast_info={"last_price": 55.25},
            history_by_interval={},
        )

        with patch("services.quote_service.yf.Ticker", return_value=ticker):
            price = get_stock_price("MSFT")

        self.assertEqual(price, 55.25)

    def test_price_only_lookup_falls_back_to_daily_close(self):
        daily = pd.DataFrame(
            {
                "Open": [98.0, 100.0],
                "High": [100.0, 103.0],
                "Low": [97.0, 99.0],
                "Close": [99.0, 102.0],
            },
            index=pd.to_datetime(["2026-12-22", "2026-12-23"]),
        )
        ticker = FakeTicker(
            history_by_interval={
                "5m": RuntimeError("intraday endpoint unavailable"),
                "1d": daily,
            }
        )

        with patch("services.quote_service.yf.Ticker", return_value=ticker):
            price = get_stock_price("AAPL")

        self.assertEqual(price, 102.0)


if __name__ == "__main__":
    unittest.main()
