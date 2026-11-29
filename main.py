import hmac
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from flagsmith import Flagsmith
from flagsmith.models import DefaultFlag
from pydantic import BaseModel

BASE = Path(__file__).parent
PRODUCTS_FILE = BASE / "products.json"
CARTS_FILE = BASE / "carts.json"

# Optional: read settings from backend/.env so you don't have to re-export them in every terminal.
try:
    from dotenv import load_dotenv

    load_dotenv(BASE / ".env")
except ImportError:
    pass

# Set these in your terminal before starting uvicorn (see README).
FLAGSMITH_KEY = os.getenv("FLAGSMITH_KEY", "YOUR_SERVER_KEY")
ADMIN_USER = os.getenv("ADMIN_USER", "admin")
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "change-me")

if FLAGSMITH_KEY == "YOUR_SERVER_KEY":
    print("WARNING: FLAGSMITH_KEY is not set, so no flags can be read from Flagsmith.")
if ADMIN_PASSWORD == "change-me":
    print("WARNING: ADMIN_PASSWORD is still the default. Set your own before sharing the app.")

# If Flagsmith is unreachable, checkout stays open and promos stay off.
FAIL_OPEN = {"checkout_enabled", "pay_upi", "pay_card"}

flagsmith = Flagsmith(
    environment_key=FLAGSMITH_KEY,
    default_flag_handler=lambda name: DefaultFlag(enabled=name in FAIL_OPEN, value=None),
)

# Startup self-check: shows whether the key arrived and whether Flagsmith accepted it.
_k = FLAGSMITH_KEY
print(f"Flagsmith key: {'NOT SET' if _k == 'YOUR_SERVER_KEY' else _k[:4] + '... (' + str(len(_k)) + ' chars)'}")
for _label, _fn in (
    ("environment", lambda: flagsmith.get_environment_flags()),
    ("identity", lambda: flagsmith.get_identity_flags("baseline-no-traits")),
):
    try:
        print(f"Flagsmith check ({_label}): read {len(_fn().all_flags())} flags.")
    except Exception as e:  # noqa: BLE001
        print(f"Flagsmith check ({_label}) failed:", e)

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

RATE = {"IN": 1, "US": 0.012}  # base prices in products.json are in INR
SHIPPING_INR = 99


def load_products():
    # Read on every request, so editing products.json shows up without a restart.
    return json.loads(PRODUCTS_FILE.read_text(encoding="utf-8"))


def identity(region, tier):
    return f"demo-{region}-{tier}", {"region": region, "tier": tier}


def evaluate(region, tier):
    ident, traits = identity(region, tier)
    f = flagsmith.get_identity_flags(ident, traits=traits)
    sale = f.is_feature_enabled("flash_sale")
    try:  # remote config: the discount % lives in the flag's value
        pct = min(max(float(f.get_feature_value("discount_percent") or 0), 0), 90)
    except (TypeError, ValueError):
        pct = 0.0
    sale = sale and pct > 0  # the switch is on but no discount is configured: don't advertise a sale
    payments = [{"id": "card", "label": "Credit / debit card", "enabled": f.is_feature_enabled("pay_card")}]
    if region == "IN":
        payments.insert(0, {"id": "upi", "label": "UPI", "enabled": f.is_feature_enabled("pay_upi")})
    return {
        "sale": sale,
        "discount": pct if sale else 0,
        "free_shipping": f.is_feature_enabled("free_shipping"),
        "checkout": f.is_feature_enabled("checkout_enabled"),
        "payments": payments,
    }


@app.get("/api/products")
def products(region: str = "IN", tier: str = "regular"):
    region = region if region in RATE else "IN"
    tier = tier if tier in ("regular", "gold") else "regular"
    s = evaluate(region, tier)
    rate = RATE[region]
    factor = 1 - s["discount"] / 100
    return {
        **s,
        "region": region,
        "tier": tier,
        "shipping": 0 if s["free_shipping"] else round(SHIPPING_INR * rate, 2),
        "products": [
            {**p, "original": round(p["price"] * rate, 2), "price": round(p["price"] * rate * factor, 2)}
            for p in load_products()
        ],
    }


# ---------- Saved carts (carts.json, one entry per browser) ----------
cart_lock = threading.Lock()
CART_ID_RE = re.compile(r"^[A-Za-z0-9-]{16,64}$")


def read_carts():
    try:
        return json.loads(CARTS_FILE.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def write_carts(carts):
    tmp = CARTS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(carts, indent=2), encoding="utf-8")
    os.replace(tmp, CARTS_FILE)  # atomic swap, so a crash can't leave a half-written file


def check_cart_id(cart_id):
    if not CART_ID_RE.match(cart_id):
        raise HTTPException(400, "Bad cart id.")


class CartBody(BaseModel):
    items: dict[str, int]  # product id -> quantity. Prices are never stored.


@app.get("/api/cart/{cart_id}")
def get_cart(cart_id: str):
    check_cart_id(cart_id)
    with cart_lock:
        return {"items": read_carts().get(cart_id, {})}


@app.put("/api/cart/{cart_id}")
def put_cart(cart_id: str, body: CartBody):
    check_cart_id(cart_id)
    valid = {str(p["id"]) for p in load_products()}
    items = {k: min(v, 99) for k, v in body.items.items() if k in valid and v > 0}
    with cart_lock:
        carts = read_carts()
        if items:
            carts[cart_id] = items
        else:
            carts.pop(cart_id, None)
        write_carts(carts)
    return {"items": items}


# ---------- Checkout ----------
class Item(BaseModel):
    id: int
    qty: int


class Order(BaseModel):
    items: list[Item]
    method: str
    region: str = "IN"
    tier: str = "regular"


@app.post("/api/checkout")
def checkout(order: Order):
    # The server re-checks the kill switches, so a stale browser tab can't sneak an order through.
    data = products(order.region, order.tier)
    if not data["checkout"]:
        raise HTTPException(503, "Checkout is temporarily disabled. Please try again soon.")
    method = next((m for m in data["payments"] if m["id"] == order.method), None)
    if not method or not method["enabled"]:
        raise HTTPException(503, "That payment method is unavailable right now. Pick another one.")
    prices = {p["id"]: p["price"] for p in data["products"]}
    subtotal = sum(prices[i.id] * i.qty for i in order.items if i.id in prices and i.qty > 0)
    if subtotal <= 0:
        raise HTTPException(400, "Your cart is empty.")
    return {
        "ok": True,
        "order_id": "TM-" + secrets.token_hex(3).upper(),
        "total": round(subtotal + data["shipping"], 2),
    }


# ---------- Admin only ----------
sessions = {}  # token -> expiry timestamp (in memory, fine for a demo)


class Login(BaseModel):
    username: str
    password: str


@app.post("/api/admin/login")
def login(body: Login):
    ok_user = hmac.compare_digest(body.username.encode(), ADMIN_USER.encode())
    ok_pass = hmac.compare_digest(body.password.encode(), ADMIN_PASSWORD.encode())
    if not (ok_user and ok_pass):
        raise HTTPException(401, "Wrong username or password.")
    token = secrets.token_urlsafe(32)
    sessions[token] = time.time() + 3600
    return {"token": token}


def require_admin(authorization: str = Header(default="")):
    token = authorization.removeprefix("Bearer ").strip()
    if sessions.get(token, 0) < time.time():
        raise HTTPException(401, "Sign in required.")


def flag_matrix():
    # A shopper with no traits matches no segment, so this is the plain environment default.
    defaults = {
        f.feature_name: {"enabled": f.enabled, "value": f.value}
        for f in flagsmith.get_identity_flags("baseline-no-traits").all_flags()
    }
    if not defaults:
        raise HTTPException(
            502,
            "Couldn't read any flags from Flagsmith. Check that FLAGSMITH_KEY is set to your "
            "server-side environment key in the same terminal that runs uvicorn.",
        )
    columns = []
    for region in ("IN", "US"):
        for tier in ("regular", "gold"):
            ident, traits = identity(region, tier)
            flags = flagsmith.get_identity_flags(ident, traits=traits).all_flags()
            columns.append({
                "region": region,
                "tier": tier,
                "flags": {f.feature_name: {"enabled": f.enabled, "value": f.value} for f in flags},
            })
    return {"defaults": defaults, "columns": columns}


@app.get("/api/admin/inspector", dependencies=[Depends(require_admin)])
def inspector():
    return flag_matrix()


# Track 2: the AI Ops Copilot (Gemini proposes, a person approves, the Admin API applies)
from copilot import register_copilot  # noqa: E402

register_copilot(app, flag_matrix, require_admin)