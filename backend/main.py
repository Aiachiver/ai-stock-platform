import os
from fastapi import FastAPI, Depends, WebSocket, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from pydantic import BaseModel

from database import engine, Base, SessionLocal
import models
from services.stock_service import get_stock_data
from services.quote_service import get_stock_quote
from services.prediction_service import get_prediction
from ml_model import evaluate_prediction
from advanced_engine import analyze_stock_v3
from services.premium_service import get_market_intelligence, get_strategy_backtest, get_portfolio_risk
from services.trade_service import get_price
from services.portfolio_service import get_portfolio_snapshot, build_portfolio_summary
from services.intraday_service import get_intraday_analysis
from websocket import price_stream
from auth import create_token, verify_token
from security import hash_password, verify_password

Base.metadata.create_all(bind=engine)

# create_all does not add columns to existing tables; migrate older databases safely.
from sqlalchemy import inspect, text

def ensure_trade_timestamp_column():
    columns = {column["name"] for column in inspect(engine).get_columns("trades")}
    if "created_at" not in columns:
        with engine.begin() as connection:
            connection.execute(text(
                "ALTER TABLE trades ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP"
            ))
            connection.execute(text(
                "UPDATE trades SET created_at = CURRENT_TIMESTAMP WHERE created_at IS NULL"
            ))

ensure_trade_timestamp_column()

app = FastAPI(
    title="TradeSight AI API",
    version="1.1.0",
    description=(
        "Educational stock research and paper-trading platform. "
        "Market data may be delayed. Model outputs are experimental and are not investment advice."
    ),
)
# Keep local development origins available even when production origins are
# configured on Render. ALLOWED_ORIGINS may contain one or more Vercel domains.
configured_origins = [
    origin.strip().rstrip("/")
    for origin in os.getenv("ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
]
local_origins = ["http://localhost:3000", "http://127.0.0.1:3000"]
allowed_origins = list(dict.fromkeys(local_origins + configured_origins))
# Permit this project's Vercel previews without opening CORS to arbitrary
# *.vercel.app sites. Keep the production origin explicitly listed in
# ALLOWED_ORIGINS and allow only the known project/team preview hostname.
preview_origin_regex = os.getenv(
    "VERCEL_PREVIEW_ORIGIN_REGEX",
    r"^https://ai-stock-platform-[a-z0-9-]+-suraj13\.vercel\.app$",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=preview_origin_regex,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
)

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

def get_current_user(username: str, db: Session):
    return db.query(models.User).filter(models.User.username == username).first()

def normalize_symbol(symbol: str):
    return symbol.strip().upper()

@app.get("/")
def home():
    return {"msg": "Backend is running 🚀"}

@app.get("/health")
def health():
    return {"status": "ok", "service": "tradesight-ai-api"}


@app.get("/platform/status")
def platform_status():
    """Public product-mode and data-provenance disclosure for clients."""
    return {
        "platform": "TradeSight AI",
        "mode": "paper_trading",
        "real_order_execution": False,
        "market_data_provider": "Yahoo Finance via yfinance",
        "market_data_note": "Quotes may be delayed and are not an exchange-grade real-time feed.",
        "prediction_horizon": "Next trading session",
        "prediction_status": "Experimental model output; not investment advice or a guaranteed result.",
        "risk_disclosure": "Historical model metrics do not guarantee future performance.",
    }

@app.get("/stock/{symbol}")
def stock(symbol: str):
    try:
        return {"ohlc": get_stock_data(normalize_symbol(symbol))}
    except Exception as e:
        return {"error": str(e), "ohlc": []}


@app.get("/intraday/{symbol}")
def intraday_analysis(symbol: str):
    """Short-horizon intraday research; technical scores are not guarantees."""
    try:
        return get_intraday_analysis(normalize_symbol(symbol))
    except Exception:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="Intraday market data is temporarily unavailable.")

@app.get("/quote/{symbol}")
def stock_quote(symbol: str):
    try:
        return get_stock_quote(normalize_symbol(symbol))
    except Exception as e:
        return {"symbol": normalize_symbol(symbol), "error": str(e)}

@app.get("/performance/{symbol}")
def prediction_performance(symbol: str):
    return evaluate_prediction(normalize_symbol(symbol))

@app.get("/intelligence/{symbol}")
def advanced_stock_intelligence(symbol: str):
    """V3 calibrated research, out-of-sample validation, and paper backtest."""
    try:
        return analyze_stock_v3(normalize_symbol(symbol))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))
    except Exception:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="Advanced intelligence is temporarily unavailable; no trade signal was issued.")

@app.get("/predict/{symbol}")
def predict(symbol: str):
    try:
        return get_prediction(normalize_symbol(symbol))
    except Exception as e:
        return {"error": str(e)}

@app.post("/buy/{symbol}")
def buy(symbol: str, quantity: int = 1, db: Session = Depends(get_db), username: str = Depends(verify_token)):
    symbol = normalize_symbol(symbol)
    if quantity <= 0:
        return {"error": "Quantity must be greater than 0"}
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    price = get_price(symbol)
    if price is None:
        return {"error": "Unable to get current price"}
    order_value = price * quantity
    if order_value > user.balance:
        return {"error": "Insufficient balance", "required": round(order_value, 2), "available": round(user.balance, 2)}
    try:
        user.balance -= order_value
        db.add(models.Trade(symbol=symbol, price=price, type="BUY", quantity=quantity, user_id=user.id))
        db.commit()
        return {"msg": "bought", "symbol": symbol, "quantity": quantity, "price": price, "total": round(order_value, 2), "balance": round(user.balance, 2)}
    except Exception as e:
        db.rollback()
        return {"error": f"Buy failed: {str(e)}"}

@app.post("/sell/{symbol}")
def sell(symbol: str, quantity: int = 1, db: Session = Depends(get_db), username: str = Depends(verify_token)):
    symbol = normalize_symbol(symbol)
    if quantity <= 0:
        return {"error": "Quantity must be greater than 0"}
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    trades = db.query(models.Trade).filter(models.Trade.user_id == user.id, models.Trade.symbol == symbol).order_by(models.Trade.id).all()
    holdings = 0
    for trade in trades:
        trade_quantity = trade.quantity or 1
        holdings += trade_quantity if trade.type == "BUY" else -trade_quantity if trade.type == "SELL" else 0
    if quantity > holdings:
        return {"error": f"Not enough holdings. You have {holdings} {symbol} shares."}
    price = get_price(symbol)
    if price is None:
        return {"error": "Unable to get current price"}
    total = price * quantity
    try:
        user.balance += total
        db.add(models.Trade(symbol=symbol, price=price, type="SELL", quantity=quantity, user_id=user.id))
        db.commit()
        return {"msg": "sold", "symbol": symbol, "quantity": quantity, "price": price, "total": round(total, 2), "balance": round(user.balance, 2)}
    except Exception as e:
        db.rollback()
        return {"error": f"Sell failed: {str(e)}"}

@app.get("/history")
def history(db: Session = Depends(get_db), username: str = Depends(verify_token)):
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    return db.query(models.Trade).filter(models.Trade.user_id == user.id).order_by(models.Trade.id).all()

@app.get("/portfolio")
def portfolio(db: Session = Depends(get_db), username: str = Depends(verify_token)):
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    trades = db.query(models.Trade).filter(models.Trade.user_id == user.id).order_by(models.Trade.id).all()
    snapshot = get_portfolio_snapshot(trades, get_price)
    return {"balance": round(user.balance, 2), "holdings": snapshot["holdings"], "invested": round(snapshot["invested"], 2), "current": round(snapshot["current_value"], 2) if snapshot["current_value"] is not None else None, "profit": round(snapshot["total_profit"], 2) if snapshot["total_profit"] is not None else None, "valuation_complete": snapshot["valuation_complete"], "unpriced_symbols": snapshot["unpriced_symbols"]}

@app.get("/portfolio/summary")
def portfolio_summary(db: Session = Depends(get_db), username: str = Depends(verify_token)):
    user = get_current_user(username, db)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    trades = db.query(models.Trade).filter(
        models.Trade.user_id == user.id
    ).order_by(models.Trade.id).all()
    return build_portfolio_summary(user, trades, get_price)


@app.get("/portfolio/details")
def portfolio_details(db: Session = Depends(get_db), username: str = Depends(verify_token)):
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    trades = db.query(models.Trade).filter(models.Trade.user_id == user.id).order_by(models.Trade.id).all()
    snapshot = get_portfolio_snapshot(trades, get_price)
    holdings = snapshot["holdings"]
    invested = snapshot["invested"]
    return {"balance": round(user.balance, 2), "holdings": holdings, "invested": round(invested, 2), "current": round(snapshot["current_value"], 2) if snapshot["current_value"] is not None else None, "average_price": round(invested / holdings, 2) if holdings > 0 else 0, "realized_profit": round(snapshot["realized_profit"], 2), "unrealized_profit": round(snapshot["unrealized_profit"], 2) if snapshot["unrealized_profit"] is not None else None, "profit": round(snapshot["total_profit"], 2) if snapshot["total_profit"] is not None else None, "valuation_complete": snapshot["valuation_complete"], "unpriced_symbols": snapshot["unpriced_symbols"]}

@app.get("/portfolio/positions")
def portfolio_positions(db: Session = Depends(get_db), username: str = Depends(verify_token)):
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    trades = db.query(models.Trade).filter(models.Trade.user_id == user.id).order_by(models.Trade.id).all()
    summary = build_portfolio_summary(user, trades, get_price)
    return summary["positions"]

@app.get("/portfolio/chart")
def portfolio_chart(db: Session = Depends(get_db), username: str = Depends(verify_token)):
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    trades = db.query(models.Trade).filter(models.Trade.user_id == user.id).order_by(models.Trade.id).all()
    summary = build_portfolio_summary(user, trades, get_price)
    return summary["chart"]

@app.get("/insights/{symbol}")
def market_intelligence(symbol: str):
    try:
        return get_market_intelligence(normalize_symbol(symbol))
    except Exception as e:
        return {"symbol": normalize_symbol(symbol), "error": "Market intelligence is temporarily unavailable"}

@app.get("/backtest/{symbol}")
def strategy_backtest(symbol: str, fast_window: int = 20, slow_window: int = 50):
    try:
        return get_strategy_backtest(normalize_symbol(symbol), fast_window, slow_window)
    except Exception as e:
        return {"error": "Unable to run strategy backtest"}

@app.get("/portfolio/risk")
def portfolio_risk(db: Session = Depends(get_db), username: str = Depends(verify_token)):
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    trades = db.query(models.Trade).filter(models.Trade.user_id == user.id).order_by(models.Trade.id).all()
    try:
        return get_portfolio_risk(trades)
    except Exception:
        return {"error": "Unable to calculate portfolio risk"}

@app.websocket("/ws/{symbol}")
async def websocket_endpoint(websocket: WebSocket, symbol: str):
    await price_stream(websocket, normalize_symbol(symbol))

@app.websocket("/ws/crypto/{symbol}")
async def crypto_websocket_endpoint(websocket: WebSocket, symbol: str):
    from websocket import crypto_trade_stream
    await crypto_trade_stream(websocket, normalize_symbol(symbol))

class LoginData(BaseModel):
    username: str
    password: str

@app.post("/login")
def login(data: LoginData, db: Session = Depends(get_db)):
    username = data.username.strip()
    if not username or not data.password:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Username and password are required")

    user = db.query(models.User).filter(models.User.username == username).first()
    if not user or not verify_password(data.password, user.password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password")

    # Migrate legacy plaintext passwords to bcrypt after a successful login.
    if not user.password.startswith(("$2a$", "$2b$", "$2y$")):
        user.password = hash_password(data.password)
        db.commit()

    return {"status": "success", "token": create_token(user.username)}

@app.get("/me")
def current_user(db: Session = Depends(get_db), username: str = Depends(verify_token)):
    user = get_current_user(username, db)
    if not user:
        return {"error": "User not found"}
    return {"id": user.id, "username": user.username, "balance": round(user.balance, 2)}

@app.post("/register")
def register(data: LoginData, db: Session = Depends(get_db)):
    username = data.username.strip()
    if len(username) < 3 or len(username) > 50:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Username must be 3–50 characters")
    if len(data.password) < 8:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Password must be at least 8 characters")
    if len(data.password.encode("utf-8")) > 72:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Password must be at most 72 UTF-8 bytes")
    existing_user = db.query(models.User).filter(models.User.username == username).first()
    if existing_user:
        return {"status": "fail", "message": "Username already exists"}
    new_user = models.User(username=username, password=hash_password(data.password), balance=10000.0)
    try:
        db.add(new_user)
        db.commit()
        db.refresh(new_user)
        return {"status": "success", "message": "Registration successful", "user_id": new_user.id}
    except Exception:
        db.rollback()
        return {"status": "fail", "message": "Registration failed. Please try again."}
