# ToggleMart: a Flagsmith-powered flash sale store

ToggleMart is a small e-commerce store built for **Toggle Wars, the Flagsmith Experimentation Hackathon** (WeMakeDevs). It shows how feature flags change a real shopping experience **while the app is running**, with no redeploy: who sees a flash sale, how big the discount is, who gets free shipping, and which payment methods or checkout itself can be paused instantly.

> **Track entered: AI Agents and Feature Flags**, with an **Ops Copilot** that turns plain-English incident requests into safe, human-approved flag changes.
>
> Demo video: [Video](https://www.loom.com/share/840f8643906340409a9a2d4abe5c541f)

## Table of contents

1. [What this proof of concept is about](#what-this-proof-of-concept-is-about)
2. [Tech stack](#tech-stack)
3. [How Flagsmith is used](#how-flagsmith-is-used)
4. [Flags, segments and traits](#flags-segments-and-traits)
5. [System design](#system-design)
6. [Flagsmith cases and how the system reacts](#flagsmith-cases-and-how-the-system-reacts)
7. [Demo scenarios](#demo-scenarios)
8. [Ops Copilot (AI agent)](#ops-copilot-ai-agent)
9. [Setup](#setup)
10. [API reference](#api-reference)
11. [Design decisions and limits](#design-decisions-and-limits)
12. [Troubleshooting](#troubleshooting)
13. [Future work](#future-work)

---

## What this proof of concept is about

Launching a sale is risky. You want to roll it out to some shoppers first, change the discount without shipping code, and have a big red button if checkout breaks. Feature flags solve exactly this, and they also introduce a new problem: **a flag change takes a moment to reach everyone**.

ToggleMart makes both sides visible:

- **Targeting.** The flash sale is on by default for nobody, but India shoppers and Gold members get it through segment rules. Flip one universal switch and everybody gets it.
- **Remote config.** The discount percentage is not in the code. It is the *value* of a Flagsmith flag, so changing `50` to `30` reprices the store within seconds.
- **Kill switches.** Checkout and each payment method (UPI, card) have their own flag. Turn one off and the cart reacts, and the server refuses the order even if a browser tab is stale.
- **Visibility for staff.** A sign-in protected inspector shows what each type of shopper receives right now, highlighting where a segment rule changed the result.

Payment is **simulated**. No real money moves and card or UPI details never leave the browser.

---

## Tech stack

| Layer | Technology | Why |
|---|---|---|
| Feature flags | **Flagsmith** (cloud) with the **Python server-side SDK** | Identities, traits, segments, segment overrides and remote config values |
| Backend | **Python, FastAPI, Uvicorn** | Small, fast API. Evaluates flags server-side so the Flagsmith key never reaches the browser |
| AI agent | **Google Gemini API** (free tier), called from the backend | Turns a plain-English request into a structured flag-change proposal |
| Frontend | **React 18 with Vite** | Storefront, cart drawer, payment screen and admin inspector |
| Storage | **JSON files** (`products.json`, `carts.json`) | Zero setup for a demo. Swap for a database later |
| Config | **Environment variables / `.env`** | Keeps secrets out of the repo |
| Diagrams | **Mermaid** | Renders directly on GitHub |

---

## How Flagsmith is used

| Flagsmith feature | Where it is used |
|---|---|
| **Identities and traits** | Each shopper type is an identity (`demo-IN-gold`, `demo-US-regular`, and so on). The traits `region` and `tier` are sent with every evaluation |
| **Segments** | `india_users` (`region` = `IN`) and `gold_users` (`tier` = `gold`) |
| **Segment overrides** | `flash_sale` is OFF by default and forced ON for both segments. `free_shipping` is forced ON for `gold_users` |
| **Remote config (flag value)** | `discount_percent` holds the discount number. Editing it in the dashboard reprices the store |
| **Boolean flags as kill switches** | `checkout_enabled`, `pay_upi`, `pay_card` |
| **Default flag handler** | If Flagsmith is unreachable the backend fails open for checkout and payments, and keeps promotions off |
| **Server-side evaluation** | The backend reads flags per request and computes prices itself |
| **Admin (management) API** | The Ops Copilot writes approved changes to the environment default of a flag and reads the resulting state back |
| **Reading flags for tooling** | The admin inspector evaluates four shopper types plus a no-trait baseline and diffs them |

---

## Flags, segments and traits

**Traits** (sent by the app with every request)

| Trait | Values | Set by |
|---|---|---|
| `region` | `IN`, `US` | Region selector in the header |
| `tier` | `regular`, `gold` | Membership selector in the header |

**Segments**

| Segment | Rule |
|---|---|
| `india_users` | `region` Exactly Matching `IN` |
| `gold_users` | `tier` Exactly Matching `gold` |

**Flags**

| Flag | Default | Value | Segment overrides | Controls |
|---|---|---|---|---|
| `flash_sale` | OFF | none | `india_users` ON, `gold_users` ON | Whether the shopper sees the sale |
| `discount_percent` | ON | `50` | none | Discount size. Sale shows only if the number is above 0 |
| `free_shipping` | OFF | none | `gold_users` ON | Shipping fee waived for Gold |
| `checkout_enabled` | ON | none | none | Kill switch for all ordering |
| `pay_upi` | ON | none | none | UPI option (India only) |
| `pay_card` | ON | none | none | Card option |

**What each shopper type gets with the default setup**

| Shopper | Sale | Free shipping |
|---|---|---|
| India, regular | Yes (region segment) | No |
| India, Gold | Yes | Yes |
| USA, regular | No | No |
| USA, Gold | Yes (early access) | Yes |

Names are case sensitive. The flag and segment names must match exactly.

---

## System design

### Architecture

```mermaid
flowchart LR
    subgraph Browser
        UI["React shop (Vite)"]
        ADM["Admin inspector at #/admin"]
        LS[("localStorage: region, tier, cartId")]
    end
    subgraph Backend["FastAPI backend"]
        API["REST API"]
        EV["Flag evaluation"]
        AUTH["Admin auth with session token"]
    end
    subgraph Files["JSON storage"]
        P[("products.json")]
        C[("carts.json")]
    end
    FS["Flagsmith cloud"]
    OP["Operator using the Flagsmith dashboard"]

    UI -->|"polls every 3 seconds"| API
    ADM -->|"Bearer token, every 4 seconds"| API
    UI --- LS
    API --> EV
    API --> AUTH
    EV -->|"identity and traits"| FS
    API --> P
    API --> C
    OP -->|"toggle flags, edit segments and values"| FS
```

The browser never talks to Flagsmith. It only talks to the backend, which holds the server-side key, evaluates flags, and returns final prices and states.

### Use case diagram

```mermaid
flowchart LR
    S(["Shopper"])
    G(["Gold member"])
    A(["Staff admin"])
    O(["Flag operator"])
    subgraph TM["ToggleMart"]
        U1("Browse and search products")
        U2("See flash sale pricing")
        U3("Switch region")
        U4("Manage a saved cart")
        U5("Pay with UPI or card, simulated")
        U6("Get early sale access and free shipping")
        U7("Sign in to the staff area")
        U8("Inspect flags per shopper type")
    end
    subgraph FSD["Flagsmith dashboard"]
        U9("Turn the sale on or off")
        U10("Change the discount percentage")
        U11("Pause checkout or a payment method")
        U12("Edit segments and overrides")
    end
    S --> U1
    S --> U2
    S --> U3
    S --> U4
    S --> U5
    G -.->|"is a"| S
    G --> U6
    A --> U7
    U7 --> U8
    O --> U9
    O --> U10
    O --> U11
    O --> U12
```

### How the flash sale decision is made

```mermaid
flowchart TD
    A["Shopper picks region and tier"] --> B["Backend sends identity and traits to Flagsmith"]
    B --> C{"flash_sale default ON?"}
    C -->|"Yes"| ON["flash_sale ON"]
    C -->|"No"| D{"region equals IN? (india_users)"}
    D -->|"Yes"| ON
    D -->|"No"| E{"tier equals gold? (gold_users)"}
    E -->|"Yes"| ON
    E -->|"No"| OFF["flash_sale OFF"]
    ON --> F{"discount_percent value above 0?"}
    F -->|"Yes"| SALE["Sale shown: banner, badges, reduced prices"]
    F -->|"No"| NOSALE["No sale shown"]
    OFF --> FULL["Full prices"]
```

### Page load and polling

```mermaid
sequenceDiagram
    participant U as Browser
    participant B as FastAPI
    participant F as Flagsmith
    U->>B: GET /api/cart/cartId
    B-->>U: saved cart items
    loop every 3 seconds
        U->>B: GET /api/products with region and tier
        B->>F: get identity flags with traits
        F-->>B: flag states and values
        B-->>U: products with final prices, sale, shipping, payment methods, checkout state
    end
```

### What happens when an operator flips a flag

```mermaid
sequenceDiagram
    actor Op as Operator
    participant F as Flagsmith
    participant B as FastAPI
    participant U as Shopper browser
    Op->>F: change discount_percent from 50 to 30
    Note over F: the change is live immediately
    U->>B: next poll, at most 3 seconds later
    B->>F: evaluate flags
    F-->>B: discount_percent is 30
    B-->>U: prices recalculated at 30 percent
    Note over U: banner, badges and cart totals update
```

The gap between "flipped" and "visible" is the propagation delay: up to the polling interval plus one API round trip. The status line in the footer shows when flags were last checked.

### Checkout and the server-side kill switch

```mermaid
sequenceDiagram
    participant U as Browser
    participant B as FastAPI
    participant F as Flagsmith
    U->>U: open payment screen and enter details
    Note over U: card and UPI details never leave the browser
    U->>B: POST /api/checkout with items and method only
    B->>F: re-evaluate flags for this shopper
    alt checkout_enabled is OFF
        B-->>U: 503 checkout paused
    else chosen payment method flag is OFF
        B-->>U: 503 method unavailable
    else cart is empty
        B-->>U: 400 empty cart
    else all checks pass
        B->>B: recompute total from server-side prices
        B-->>U: ok with order id and total
        U->>B: PUT /api/cart with an empty cart
    end
```

This is why a stale tab cannot sneak an order through: the UI hides or disables things based on flags, and the server independently enforces the same flags.

### Admin sign-in and the flag inspector

```mermaid
sequenceDiagram
    participant S as Staff
    participant B as FastAPI
    participant F as Flagsmith
    S->>B: POST /api/admin/login with username and password
    B-->>S: session token valid for one hour
    loop every 4 seconds
        S->>B: GET /api/admin/inspector with Bearer token
        B->>F: evaluate 4 shopper types and a no-trait baseline
        F-->>B: flags per shopper type
        B-->>S: matrix of default versus targeted values
    end
    Note over S,B: without a valid token the API answers 401
```

### Data model

```mermaid
erDiagram
    PRODUCT {
        int id
        string name
        string category
        string emoji
        float rating
        int price_inr
    }
    CART {
        string cart_id
    }
    CART_ITEM {
        int product_id
        int qty
    }
    CART ||--o{ CART_ITEM : contains
    CART_ITEM }o--|| PRODUCT : refers_to
```

`products.json` holds the catalogue (base prices in INR, converted for USA at a fixed rate). `carts.json` stores only product IDs and quantities per anonymous cart ID. **Prices are never stored**, so a saved cart always reflects the current flags.

---

## Flagsmith cases and how the system reacts

| # | Change in Flagsmith | Who is affected | How the system reacts |
|---|---|---|---|
| 1 | `flash_sale` default OFF to ON | Everyone | Sale banner, badges and reduced prices appear for all shoppers within about 3 seconds |
| 2 | `flash_sale` default ON to OFF | Shoppers without an override | The sale disappears for USA regular shoppers. India shoppers and Gold members keep it through their segments |
| 3 | `discount_percent` value 50 to 30 | Everyone seeing a sale | Banner text, badges, prices and cart totals update. The cart stores only IDs, so totals follow the new price |
| 4 | `discount_percent` missing, empty, `0` or not a number | Everyone | No sale is advertised, to avoid showing "0% off" |
| 5 | `india_users` override removed from `flash_sale` | India regular shoppers | They lose the sale unless the default is ON |
| 6 | Shopper switches Regular to Gold | That shopper | New identity and trait sent, so the sale and free shipping appear on the next evaluation |
| 7 | Shopper switches India to USA | That shopper | Currency, payment methods and region-segment results change. UPI is only offered in India |
| 8 | `free_shipping` override for `gold_users` | Gold members | Shipping line shows "Free for Gold". Others pay the shipping fee |
| 9 | `pay_upi` OFF | India shoppers | UPI is greyed out as "Temporarily unavailable" and card is auto-selected. If a payment screen is already open, the server rejects UPI at pay time |
| 10 | `pay_card` OFF | All regions | Card is greyed out. USA shoppers have no payment method left, so ordering is disabled. India falls back to UPI |
| 11 | `checkout_enabled` OFF | Everyone | The cart shows a maintenance notice and the order button is disabled. The server rejects orders with a 503 |
| 12 | Flagsmith unreachable | Everyone | Default handler applies: promotions off, checkout and payment methods stay on (fail open), full prices |
| 13 | Backend unreachable | Everyone | The footer shows "Can't reach the backend", and the last data stays on screen |

---

## Demo scenarios

Start with the default setup from the table above, then try these.

| # | Action | Look at | Expected result |
|---|---|---|---|
| 1 | Nothing, just compare | India regular, India Gold, USA regular, USA Gold | Sale for three of four, free shipping for Gold only |
| 2 | `flash_sale` default to ON | USA regular | Sale appears: a universal launch |
| 3 | `flash_sale` default back to OFF | USA regular, then India | Sale disappears for USA but India keeps it |
| 4 | `discount_percent` 50 to 30 | Any sale shopper, with items in the cart | Prices, badges and cart total change without a reload |
| 5 | `pay_upi` OFF | India, payment screen open | UPI greys out. Press Pay on UPI and the server rejects it |
| 6 | `pay_card` OFF | USA | No payment method available, order button disabled |
| 7 | `checkout_enabled` OFF | Anyone with a cart | Maintenance notice and disabled button |
| 8 | Switch Regular to Gold | USA regular | Sale and free shipping appear |
| 9 | Reload the page | Any | Region, tier and cart are still there |
| 10 | Open `/#/admin` and sign in | Staff | Matrix of all shopper types. Cells that differ from the default are highlighted and change a few seconds after each flip |
| 11 | Pay with `4000 0000 0000 0002` or `fail@upi` | Payment screen | Simulated decline |

Test payment inputs: card `4242 4242 4242 4242` with any future expiry and any CVV succeeds. UPI IDs look like `name@bank`.

---

## Ops Copilot (AI agent)

**Problem it solves.** When something breaks during a sale, staff lose minutes in the Flagsmith dashboard working out which flag to change, for which environment, and what else it affects. The Ops Copilot shortens that to one sentence and one click, with a person still in control.

**How it works.** In the staff area (`/#/admin`, after signing in) type a request such as:

- "UPI payments are failing for India, contain it"
- "Make the sale 30% off"
- "Checkout is throwing errors, pause orders"
- "Start the flash sale for everyone"

The copilot reads the current flag state (including what each shopper type sees), asks Gemini for the smallest safe change, and shows a proposal with the flag, its current value, the proposed value and a risk level. **Nothing changes until you press Approve.** On approval the backend applies the change through the Flagsmith Admin API, reads the resulting state back from Flagsmith, and writes an audit entry. The shop then reflects the change within a few seconds.

```mermaid
sequenceDiagram
    actor St as Staff
    participant UI as Admin page
    participant B as FastAPI
    participant G as Gemini
    participant F as Flagsmith
    St->>UI: types a request
    UI->>B: POST /api/admin/copilot/propose
    B->>F: read flag state for 4 shopper types
    B->>G: request plus current state
    alt Gemini answers
        G-->>B: proposed change as JSON
        B->>B: save the answer in the cache
    else Gemini is busy or the answer is invalid
        B->>B: use the saved answer for this request
    end
    B->>B: validate, allow-list, clamp values, compute risk
    B-->>UI: proposal with before and after
    St->>UI: Approve
    UI->>B: POST /api/admin/copilot/apply
    B->>F: confirm flags are unchanged since the proposal
    B->>F: Admin API PATCH of the environment default
    F-->>B: state now held by Flagsmith
    B-->>UI: receipt, also written to audit_log.json
    Note over UI,F: the shop picks the change up on its next poll
```

**Safety rules enforced in code** (the model only suggests, the server decides):

| Rule | How |
|---|---|
| Only six allow-listed flags can change | Anything else in the model's answer is dropped |
| Only environment defaults change | Segment rules and overrides are never touched. If a request needs that (for example ending the sale for India), the copilot says a person must do it in the dashboard |
| Values are bounded | `discount_percent` is clamped to 0 to 90 |
| Risk is computed by the server | Turning off checkout is high, turning off a payment method or starting a sale is medium |
| Human approval required | The browser only sends a proposal ID. The server applies the proposal it stored, never data sent by the browser |
| No stale approvals | If the flags changed after the proposal was made, applying is refused |
| One use only, short life | A proposal can be applied once and expires after 15 minutes |
| Audit trail | Every applied change is appended to `backend/audit_log.json` |
| Staff only | All copilot endpoints require the admin session token |

**Reliability on the Gemini free tier.** The free tier sometimes returns nothing, so the backend retries briefly, saves every good answer to `backend/ai_cache.json`, and if Gemini still fails, reuses the saved answer for the same request. A saved answer is re-validated against the flags as they are right now, and still needs approval. Each proposal carries a small `live` or `saved` tag so it is always clear where an answer came from. The five example requests also have built-in answers (tagged `preset`), so they still work before anything has been saved. Both fallbacks go through the same validation and approval as a live answer. Run `python warm_cache.py` once before a demo to save a live answer for each example request.

---

## Setup

### Prerequisites

- Python 3.10 or newer
- Node.js 18 or newer
- A free Flagsmith account (https://flagsmith.com)

### 1. Configure Flagsmith

1. Create an **organisation** (choose the public SaaS option), a **project** and an **environment**.
2. In the environment settings, create a **server-side SDK key** and copy it.
3. Create the two **segments** (Segments in the left menu):
   - `india_users`: trait `region` Exactly Matching `IN`
   - `gold_users`: trait `tier` Exactly Matching `gold`
4. Create the **flags** (Features, Create Feature) as in the [flag table](#flags-segments-and-traits). Put `50` in the Value field of `discount_percent`.
5. Open `flash_sale`, add segment overrides for `india_users` and `gold_users` set to ON, and save. Do the same for `free_shipping` with `gold_users`.

### 2. Run the backend

```bash
git clone https://github.com/Yuti2908/Flash-Sale-Flagsmith.git
cd Flash-Sale-Flagsmith/backend

python -m venv .venv
# Windows PowerShell:  .venv\Scripts\Activate.ps1
# Mac or Linux:        source .venv/bin/activate

pip install -r requirements.txt
```

Create your settings file by copying the template and filling it in:

```bash
# Windows PowerShell
copy .env.example .env
# Mac or Linux
cp .env.example .env
```

```
FLAGSMITH_KEY=your_server_side_environment_key
ADMIN_USER=admin
ADMIN_PASSWORD=pick-a-strong-password

# Ops Copilot
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-2.5-flash
# Only needed to APPLY approved changes (proposals work without them):
FLAGSMITH_ADMIN_KEY=your_organisation_api_key
FLAGSMITH_ENV_KEY=your_environment_client_side_key
FLAGSMITH_PROJECT_ID=your_project_number
```

Where to find the Ops Copilot values:

| Value | Where |
|---|---|
| `GEMINI_API_KEY` | Google AI Studio. Set `GEMINI_MODEL` to a model your key can use |
| `FLAGSMITH_ADMIN_KEY` | Flagsmith dashboard: click your organisation name in the top navigation bar, then open the **API Access** tab (called **API Keys** in some versions) and create a key. This is an **Organisation** API key, not the SDK key |
| `FLAGSMITH_ENV_KEY` | The client-side key of your environment. It is the part after `/environment/` in the dashboard URL, and is also shown in the environment settings |
| `FLAGSMITH_PROJECT_ID` | The number after `/project/` in the dashboard URL |

The Flagsmith write endpoint used is marked experimental in Flagsmith's docs and does not work on environments that require change requests.

Start the server:

```bash
uvicorn main:app --reload
```

On startup you should see the key's first four characters and `read N flags`. If you see `NOT SET`, the key did not load (see [Troubleshooting](#troubleshooting)).

Prefer environment variables to a `.env` file? In PowerShell use `$env:FLAGSMITH_KEY="..."`, in cmd use `set FLAGSMITH_KEY=...`, on Mac or Linux use `export FLAGSMITH_KEY=...`, in the same terminal that runs uvicorn.

### 3. Run the frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173/** for the shop and **http://localhost:5173/#/admin** for the staff inspector.

The frontend calls the backend at `http://127.0.0.1:8000`. If you change the backend address, edit the `API` constant at the top of `frontend/src/App.jsx` and `frontend/src/Admin.jsx`.

### Project structure

```
Flash-Sale-Flagsmith/
├── backend/
│   ├── main.py              API, flag evaluation, carts, checkout, admin
│   ├── copilot.py           Ops Copilot: Gemini proposals, validation, approval, Admin API apply
│   ├── warm_cache.py        saves an answer for each example request
│   ├── products.json        product catalogue (edit freely)
│   ├── requirements.txt
│   ├── .env.example         copy to .env
│   ├── carts.json           created at runtime, git-ignored
│   ├── ai_cache.json        saved Gemini answers, git-ignored
│   └── audit_log.json       applied copilot changes, git-ignored
├── frontend/
│   └── src/
│       ├── App.jsx          shop, cart drawer, payment screen, router
│       ├── Admin.jsx        staff sign-in and flag inspector
│       ├── Copilot.jsx      Ops Copilot panel
│       └── App.css
└── README.md
```

---

## API reference

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/products?region=IN&tier=gold` | none | Products with final prices, plus sale, discount, shipping, payment methods and checkout state |
| GET | `/api/cart/{cart_id}` | none (random ID) | Load a saved cart |
| PUT | `/api/cart/{cart_id}` | none (random ID) | Save a cart as product ID to quantity |
| POST | `/api/checkout` | none | Re-checks the kill switches, recomputes the total, returns an order ID |
| POST | `/api/admin/login` | credentials | Returns a one-hour session token |
| GET | `/api/admin/inspector` | Bearer token | Flag matrix for the four shopper types |
| GET | `/api/admin/copilot/examples` | Bearer token | Example requests and whether applying is configured |
| POST | `/api/admin/copilot/propose` | Bearer token | Ask Gemini for a validated change proposal |
| POST | `/api/admin/copilot/apply` | Bearer token | Apply a stored proposal through the Flagsmith Admin API |

---

## Design decisions and limits

- **Flags are evaluated on the server.** The key stays secret and prices cannot be tampered with from the browser.
- **Polling, not push.** The UI polls every 3 seconds. It is simple and makes the propagation delay visible. Flagsmith's other delivery options (streaming or local evaluation) could shorten it.
- **Enforced twice.** The UI reacts to flags for a good experience, and `/api/checkout` re-checks them for safety.
- **Fail open for checkout, fail closed for promotions.** If Flagsmith is unreachable, customers can still buy at full price, and nobody gets an accidental discount.
- **Only IDs and quantities are saved in carts.** Prices are recomputed from current flags.
- **The model proposes, the server disposes.** Gemini only suggests a change. Validation, allow-listing, risk scoring, approval and the write itself all happen in code the model cannot influence.
- **Payment is a simulation.** No gateway is called and no card or UPI data is sent to or stored by the backend.
- **Admin auth is demo-grade.** One shared login, in-memory sessions, no HTTPS, and CORS is open (`*`) for local development. Use proper authentication and restrict origins before any real deployment.
- **JSON files are not a database.** Fine for a demo, not for concurrent production use.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Startup prints `Flagsmith key: NOT SET` | The key did not reach uvicorn. Put it in `backend/.env`, or set it in the **same terminal** that runs uvicorn. In PowerShell use `$env:FLAGSMITH_KEY="..."` (plain `set` does not work there) |
| Inspector says it can't read any flags | Same cause as above, or the key is the wrong one. Use the server-side key from the same environment where you created the flags |
| Banner says "0% off" or no sale shows when it should | `discount_percent` is missing, disabled, or its value is not a plain number. Enter `50`, not `50%` |
| Sale never appears for a segment | Check the segment rule: the trait name and value are case sensitive (`region` = `IN`, `tier` = `gold`), and the override on `flash_sale` is set to ON and saved |
| Footer says "Can't reach the backend" | Backend is not running, or is not on port 8000 |
| Blank white page | Open the browser console (F12). The app also shows an error screen with the message. Use `http://localhost:5173/`, not a URL with extra path parts |
| Copilot says "The assistant is busy" | Gemini returned nothing and there is no saved or preset answer for that custom request. The uvicorn terminal prints the reason (for example a wrong `GEMINI_MODEL` or key). Try again, or use one of the example requests |
| Copilot cannot apply | Set `FLAGSMITH_ADMIN_KEY`, `FLAGSMITH_ENV_KEY` and `FLAGSMITH_PROJECT_ID`. The admin key must be an Organisation API key |
| Port already in use | Stop the old server, or run uvicorn with `--port 8001` and update the `API` constant |

---

## Future work

- A/B test with a multivariate flag and a small results panel (conversion per variant).
- Scheduled flag changes for a true "12:00 local time" launch.
- Faster propagation with streaming or local evaluation.
- Test-mode payment gateway integration.
- A real database, proper authentication and automated tests.
- Docker Compose for one-command startup.

<!--
Screenshots to add (save under docs/ and uncomment):
![Shop with flash sale](docs/shop.png)
![Cart and payment](docs/payment.png)
![Admin inspector](docs/inspector.png)
-->
