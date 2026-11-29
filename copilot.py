"""Ops Copilot for ToggleMart.

Flow: staff describe a problem -> Gemini proposes a flag change -> the server validates it
-> a human approves -> the Flagsmith Admin API applies it -> the result is read back.

Safety rules enforced in code, not left to the model:
  * only the allow-listed flags can change, and only their environment defaults
  * discount values are clamped to 0-90
  * risk is computed by the server
  * "apply" uses the proposal stored on the server, never data sent by the browser
  * a proposal is refused if the flags changed after it was made
  * every applied change is written to audit_log.json
"""
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path

import requests
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

BASE = Path(__file__).parent
CACHE_FILE = BASE / "ai_cache.json"
AUDIT_FILE = BASE / "audit_log.json"

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
ADMIN_KEY = os.getenv("FLAGSMITH_ADMIN_KEY", "")  # Organisation API key (Organisation Settings > API Keys)
ENV_KEY = os.getenv("FLAGSMITH_ENV_KEY", "")  # the environment's client-side key, from the dashboard URL
PROJECT_ID = os.getenv("FLAGSMITH_PROJECT_ID", "")  # number after /project/ in the dashboard URL
ADMIN_URL = os.getenv("FLAGSMITH_ADMIN_URL", "https://api.flagsmith.com/api").rstrip("/")


def _status(v):
    return "set" if v else "MISSING"


print(
    f"Copilot config: GEMINI_API_KEY {_status(GEMINI_API_KEY)}, model {GEMINI_MODEL}, "
    f"FLAGSMITH_ADMIN_KEY {_status(ADMIN_KEY)}, FLAGSMITH_ENV_KEY {_status(ENV_KEY)}, "
    f"FLAGSMITH_PROJECT_ID {_status(PROJECT_ID)}"
)

FLAGS = {
    "flash_sale": "Master switch for the flash sale. The India and Gold segments can keep it on even when this is off.",
    "discount_percent": "Whole-number discount used while the sale is live. Its value is 0 to 90.",
    "free_shipping": "Waives the shipping fee. The Gold segment already gets it.",
    "checkout_enabled": "Kill switch. When off, nobody can place orders.",
    "pay_upi": "UPI payment option, India only. When off it is greyed out.",
    "pay_card": "Card payment option. When off it is greyed out.",
}

EXAMPLES = [
    "UPI payments are failing for India, contain it",
    "Make the sale 30% off",
    "Checkout is throwing errors, pause orders",
    "Start the flash sale for everyone",
    "Card payments are timing out, switch them off",
]



def _preset(summary, reasoning, flag, enabled=None, value=None):
    return json.dumps({
        "summary": summary,
        "reasoning": reasoning,
        "changes": [{"flag": flag, "enabled": enabled, "value": value}],
    })


# Built-in answers for the example requests. Used only when Gemini fails and nothing is saved.
# They go through the same validation as a Gemini answer and are tagged "preset" in the UI.
PRESETS = {
    EXAMPLES[0].lower(): _preset(
        "Switch off the UPI payment option while it is investigated.",
        "Turning off only pay_upi keeps the impact small: card payments and checkout stay available, and India shoppers see UPI as temporarily unavailable.",
        "pay_upi", enabled=False,
    ),
    EXAMPLES[1].lower(): _preset(
        "Set the sale discount to 30%.",
        "Only the discount value changes. The sale stays on for the same shoppers, and prices and cart totals update within a few seconds.",
        "discount_percent", value=30,
    ),
    EXAMPLES[2].lower(): _preset(
        "Pause all ordering by switching off checkout.",
        "checkout_enabled is the kill switch for the whole checkout. Shoppers can keep browsing and their carts are saved, but orders are refused until it is switched back on.",
        "checkout_enabled", enabled=False,
    ),
    EXAMPLES[3].lower(): _preset(
        "Turn the flash sale on for every shopper.",
        "Setting the flash_sale default to ON gives everyone the sale, including shoppers outside the India and Gold segments.",
        "flash_sale", enabled=True,
    ),
    EXAMPLES[4].lower(): _preset(
        "Switch off the card payment option while the timeouts are investigated.",
        "Turning off only pay_card limits the impact to card payments. India shoppers can still pay with UPI, but USA shoppers will have no payment method until it is switched back on.",
        "pay_card", enabled=False,
    ),
}

SYSTEM = """You are the operations copilot for ToggleMart, an online store controlled with Flagsmith feature flags.
Staff describe a problem or a goal. Propose the smallest safe change.

You may change ONLY the environment default of these flags:
%s

Rules:
- Never change segment rules or overrides. You are shown what each shopper type currently sees. If the request cannot be met by changing environment defaults (for example ending the sale for India shoppers, whose segment keeps it on), return no changes and explain what a person must do in the Flagsmith dashboard.
- Prefer the narrowest flag. A broken payment method means switching off that method, not checkout_enabled. Only switch off checkout_enabled for a checkout-wide outage.
- discount_percent takes a whole number from 0 to 90. Use "value" for it and leave "enabled" null.
- Do not invent flags. Do not change flags the request does not need.

Reply with JSON only, in this shape:
{"summary": "one sentence describing the proposed change", "reasoning": "two sentences at most: why this is the minimal right change and what shoppers will notice", "changes": [{"flag": "name", "enabled": true or false or null, "value": integer or null}]}""" % "\n".join(
    f"- {name}: {desc}" for name, desc in FLAGS.items()
)


class Unavailable(Exception):
    """Gemini could not give a usable answer."""


# ---------- small helpers ----------
def norm(v):
    if v is None:
        return ""
    try:
        return str(int(float(v)))
    except (TypeError, ValueError):
        return str(v)


def state_of(defaults, flag):
    d = defaults.get(flag) or {}
    return {"enabled": bool(d.get("enabled")), "value": d.get("value")}


def risk_of(changes):
    order = {"low": 0, "medium": 1, "high": 2}
    level = "low"
    for c in changes:
        f, a, b = c["flag"], c["after"], c["before"]
        r = "low"
        if f == "checkout_enabled" and not a["enabled"]:
            r = "high"
        elif f in ("pay_upi", "pay_card") and not a["enabled"]:
            r = "medium"
        elif f == "flash_sale" and a["enabled"] and not b["enabled"]:
            r = "medium"
        elif f == "discount_percent" and norm(a["value"]).isdigit() and int(norm(a["value"])) >= 60:
            r = "medium"
        if order[r] > order[level]:
            level = r
    return level


def clean_proposal(raw, defaults):
    """Turn the model's JSON into a validated proposal. Raises ValueError if unusable."""
    text = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.M).strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise ValueError("model did not return JSON") from e
    if not isinstance(data, dict):
        raise ValueError("unexpected shape")
    changes, seen = [], set()
    for c in (data.get("changes") or [])[:4]:
        if not isinstance(c, dict):
            continue
        flag = c.get("flag")
        if flag not in FLAGS or flag in seen:
            continue
        seen.add(flag)
        before = state_of(defaults, flag)
        after = dict(before)
        if flag != "discount_percent" and isinstance(c.get("enabled"), bool):
            after["enabled"] = c["enabled"]
        if flag == "discount_percent" and c.get("value") is not None and not isinstance(c["value"], bool):
            try:
                after["value"] = max(0, min(90, int(float(c["value"]))))
            except (TypeError, ValueError):
                pass
        if after["enabled"] == before["enabled"] and norm(after["value"]) == norm(before["value"]):
            continue  # nothing would change
        changes.append({"flag": flag, "before": before, "after": after})
    return {
        "summary": str(data.get("summary") or "")[:300],
        "reasoning": str(data.get("reasoning") or "")[:600],
        "changes": changes,
        "risk": risk_of(changes),
    }


# ---------- Gemini + answer cache ----------
def call_gemini(user_text):
    if not GEMINI_API_KEY:
        raise Unavailable("GEMINI_API_KEY is not set")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
    body = {
        "systemInstruction": {"parts": [{"text": SYSTEM}]},
        "contents": [{"role": "user", "parts": [{"text": user_text}]}],
        "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
    }
    last = "no attempt"
    for wait in (0, 1.5, 3.0):  # the free tier often fails on the first call, so retry briefly
        time.sleep(wait)
        try:
            r = requests.post(
                url, headers={"x-goog-api-key": GEMINI_API_KEY, "Content-Type": "application/json"}, json=body, timeout=12
            )
            if r.status_code == 200:
                parts = r.json()["candidates"][0]["content"]["parts"]
                text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
                if text.strip():
                    return text
                last = "empty answer"
            else:
                last = f"HTTP {r.status_code}: {r.text[:160]}"
        except (requests.RequestException, KeyError, IndexError, ValueError) as e:
            last = str(e)
    raise Unavailable(last)


cache_lock = threading.Lock()


def cache_get(key):
    try:
        return json.loads(CACHE_FILE.read_text(encoding="utf-8")).get(key)
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def cache_put(key, raw):
    with cache_lock:
        try:
            data = json.loads(CACHE_FILE.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            data = {}
        data[key] = raw
        tmp = CACHE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        os.replace(tmp, CACHE_FILE)


PROPOSALS = {}  # id -> validated proposal, held on the server until approved


def build_user(prompt, matrix):
    state = {
        "environment_defaults": matrix["defaults"],
        "what_each_shopper_sees": [
            {"shopper": f'{c["region"]} {c["tier"]}', "flags": c["flags"]} for c in matrix["columns"]
        ],
    }
    return f"Current flag state:\n{json.dumps(state)}\n\nStaff request: {prompt}"


def propose(prompt, get_matrix):
    prompt = " ".join(str(prompt).split())[:300]
    if not prompt:
        raise HTTPException(400, "Type a request first.")
    matrix = get_matrix()
    defaults = matrix["defaults"]
    key = prompt.lower()
    source = "live"
    try:
        raw = call_gemini(build_user(prompt, matrix))
        cleaned = clean_proposal(raw, defaults)
        cache_put(key, raw)  # only good answers are kept
    except (Unavailable, ValueError) as e:
        print(f"Gemini unavailable ({e}). Using a saved or preset answer if there is one.")
        busy = HTTPException(503, "The assistant is busy right now. Please try again in a moment.")
        raw, source = cache_get(key), "saved"
        if raw is None:
            raw, source = PRESETS.get(key), "preset"
        if raw is None:
            raise busy
        try:
            cleaned = clean_proposal(raw, defaults)  # re-checked against the flags as they are now
        except ValueError:
            raise busy
    now = time.time()
    for k in [k for k, v in PROPOSALS.items() if now - v["created"] > 900]:
        del PROPOSALS[k]
    pid = secrets.token_urlsafe(8)
    PROPOSALS[pid] = {**cleaned, "prompt": prompt, "source": source, "created": now}
    return {"id": pid, "source": source, **cleaned}


# ---------- Flagsmith Admin API ----------
_feature_ids = {}


def admin_headers():
    return {"Authorization": f"Api-Key {ADMIN_KEY}", "Content-Type": "application/json"}


def feature_ids():
    if _feature_ids:
        return _feature_ids
    url = f"{ADMIN_URL}/v1/projects/{PROJECT_ID}/features/?page_size=100"
    try:
        while url:
            r = requests.get(url, headers=admin_headers(), timeout=15)
            if r.status_code in (401, 403):
                raise HTTPException(502, "Flagsmith rejected FLAGSMITH_ADMIN_KEY. Use an Organisation API key.")
            if r.status_code == 404:
                raise HTTPException(502, "Flagsmith could not find FLAGSMITH_PROJECT_ID. Check the number after /project/ in the dashboard URL.")
            r.raise_for_status()
            data = r.json()
            for f in data.get("results", []):
                _feature_ids[f["name"]] = f["id"]
            url = data.get("next")
    except requests.RequestException as e:
        raise HTTPException(502, f"Could not reach the Flagsmith Admin API: {e}") from e
    return _feature_ids


def explain(r):
    try:
        body = r.json()
    except ValueError:
        body = {}
    if r.status_code in (401, 403):
        return "Flagsmith rejected the admin key."
    if r.status_code == 409 and body.get("code") == "change_requests_enabled":
        return "This environment requires change requests, so flags can't be changed through the API."
    if r.status_code == 404:
        return "Feature or environment not found. Check FLAGSMITH_ENV_KEY."
    return f"Flagsmith answered HTTP {r.status_code}."


def apply_one(change, ids):
    flag = change["flag"]
    fid = ids.get(flag)
    if fid is None:
        return {"flag": flag, "ok": False, "error": "That flag does not exist in the Flagsmith project."}
    env = {}
    if change["after"]["enabled"] != change["before"]["enabled"]:
        env["enabled"] = change["after"]["enabled"]
    if flag == "discount_percent" and norm(change["after"]["value"]) != norm(change["before"]["value"]):
        env["value"] = {"type": "integer", "value": norm(change["after"]["value"])}
    try:
        r = requests.patch(
            f"{ADMIN_URL}/__future__/environments/{ENV_KEY}/features/{fid}/",
            headers=admin_headers(),
            json={"environment_default": env},
            timeout=15,
        )
    except requests.RequestException as e:
        return {"flag": flag, "ok": False, "error": f"Could not reach Flagsmith: {e}"}
    if r.status_code != 200:
        return {"flag": flag, "ok": False, "error": explain(r)}
    ed = r.json().get("environment_default", {})  # Flagsmith answers with the state it now holds
    return {"flag": flag, "ok": True, "now": {"enabled": ed.get("enabled"), "value": (ed.get("value") or {}).get("value")}}


audit_lock = threading.Lock()


def audit(entry):
    with audit_lock:
        try:
            log = json.loads(AUDIT_FILE.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            log = []
        log.append(entry)
        AUDIT_FILE.write_text(json.dumps(log[-200:], indent=2), encoding="utf-8")


def apply_proposal(pid, get_matrix):
    p = PROPOSALS.pop(pid, None)  # one use only
    if not p or time.time() - p["created"] > 900:
        raise HTTPException(404, "That proposal expired. Ask the copilot again.")
    if not (ADMIN_KEY and ENV_KEY and PROJECT_ID):
        raise HTTPException(
            503, "Applying needs FLAGSMITH_ADMIN_KEY, FLAGSMITH_ENV_KEY and FLAGSMITH_PROJECT_ID in backend/.env."
        )
    current = get_matrix()["defaults"]
    for c in p["changes"]:
        now = state_of(current, c["flag"])
        if now["enabled"] != c["before"]["enabled"] or (
            c["flag"] == "discount_percent" and norm(now["value"]) != norm(c["before"]["value"])
        ):
            raise HTTPException(409, "The flags changed after this proposal was made. Ask the copilot again.")
    ids = feature_ids()
    results = [apply_one(c, ids) for c in p["changes"]]
    audit({
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "request": p["prompt"],
        "summary": p["summary"],
        "source": p["source"],
        "results": results,
    })
    return {"results": results}


class ProposeBody(BaseModel):
    prompt: str


class ApplyBody(BaseModel):
    id: str


def register_copilot(app, get_matrix, require_admin):
    router = APIRouter(prefix="/api/admin/copilot", dependencies=[Depends(require_admin)])

    @router.get("/examples")
    def examples():
        return {"examples": EXAMPLES, "can_apply": bool(ADMIN_KEY and ENV_KEY and PROJECT_ID)}

    @router.post("/propose")
    def propose_route(body: ProposeBody):
        return propose(body.prompt, get_matrix)

    @router.post("/apply")
    def apply_route(body: ApplyBody):
        return apply_proposal(body.id, get_matrix)

    app.include_router(router)