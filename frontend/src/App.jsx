import { Component, useEffect, useMemo, useState } from "react";
import Admin from "./Admin";
import "./App.css";

const API = "http://127.0.0.1:8000";
const POLL_MS = 3000;
const REGIONS = { IN: { label: "India", flag: "🇮🇳" }, US: { label: "USA", flag: "🇺🇸" } };
const EMPTY = { sale: false, discount: 0, shipping: 0, checkout: true, payments: [], products: [] };

// Remembered across reloads. localStorage holds the shopper's choices and an anonymous cart id.
const readSetting = (key, fallback, allowed) => {
  const v = localStorage.getItem(key);
  return allowed.includes(v) ? v : fallback;
};
const VISITOR_ID = (() => {
  let id = localStorage.getItem("experimentVisitorId");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("experimentVisitorId", id);
  }
  return id;
})();

const CART_ID = (() => {
  let id = localStorage.getItem("cartId");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("cartId", id);
  }
  return id;
})();

const stars = (r) => "★".repeat(Math.round(r)) + "☆".repeat(5 - Math.round(r));

// Shows the real error on screen instead of a blank page.
class Boundary extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) {
    return { err };
  }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div style={{ padding: 24, fontFamily: "system-ui" }}>
        <h2>Something went wrong</h2>
        <pre style={{ whiteSpace: "pre-wrap" }}>{String(this.state.err)}</pre>
        <a href="/">Back to the shop</a>
      </div>
    );
  }
}

// Tiny hash router: the shop is public, #/admin is the staff sign-in.
export default function Root() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    // The app lives at "/". If the address bar has a stray path, clean it up.
    if (window.location.pathname !== "/") {
      window.history.replaceState(null, "", "/" + window.location.hash);
    }
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return <Boundary>{hash === "#/admin" ? <Admin /> : <Shop />}</Boundary>;
}

function Shop() {
  const [region, setRegion] = useState(() => readSetting("region", "IN", ["IN", "US"]));
  const [tier, setTier] = useState(() => readSetting("tier", "regular", ["regular", "gold"]));
  const [data, setData] = useState(EMPTY);
  const [cart, setCart] = useState({});
  const [cartReady, setCartReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [method, setMethod] = useState("");
  const [payError, setPayError] = useState("");
  const [toast, setToast] = useState("");
  const [paying, setPaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [form, setForm] = useState({ upi: "", card: "", exp: "", cvv: "", name: "" });
  const [updatedAt, setUpdatedAt] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`${API}/api/products?region=${region}&tier=${tier}&visitor=${encodeURIComponent(VISITOR_ID)}`);
        const json = await res.json();
        if (!res.ok || !Array.isArray(json.products)) throw new Error("bad response");
        if (!cancelled) {
          setData(json);
          setUpdatedAt(new Date());
          setError(false);
        }
      } catch {
        if (!cancelled) setError(true);
      }
    }
    load();
    const id = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [region, tier]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 2200);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    localStorage.setItem("region", region);
    localStorage.setItem("tier", tier);
  }, [region, tier]);

  // Load the saved cart from the server once.
  useEffect(() => {
    fetch(`${API}/api/cart/${CART_ID}`)
      .then((r) => r.json())
      .then((j) => {
        setCart(j.items || {});
        setCartReady(true); // only start saving once the load worked, so we never overwrite a real cart
      })
      .catch(() => {});
  }, []);

  // Save the cart whenever it changes.
  useEffect(() => {
    if (!cartReady) return;
    fetch(`${API}/api/cart/${CART_ID}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: cart }),
    }).catch(() => {});
  }, [cart, cartReady]);

  const money = (n) =>
    region === "IN"
      ? `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
      : `$${Number(n).toFixed(2)}`;

  const categories = useMemo(() => ["All", ...new Set(data.products.map((p) => p.category))], [data.products]);
  const shown = data.products.filter(
    (p) =>
      (category === "All" || p.category === category) && p.name.toLowerCase().includes(query.toLowerCase())
  );

  const add = (p) => {
    setCart((c) => ({ ...c, [p.id]: (c[p.id] || 0) + 1 }));
    fetch(`${API}/api/experiment/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ visitor: VISITOR_ID, event: "add_to_cart" }),
    }).catch(() => {});
    setToast(`${p.name} added to cart`);
  };
  const change = (id, d) =>
    setCart((c) => {
      const n = (c[id] || 0) + d;
      const next = { ...c, [id]: n };
      if (n <= 0) delete next[id];
      return next;
    });

  const lines = data.products.filter((p) => cart[p.id]).map((p) => ({ ...p, qty: cart[p.id] }));
  const count = lines.reduce((s, l) => s + l.qty, 0);
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const saved = lines.reduce((s, l) => s + (l.original - l.price) * l.qty, 0);
  const shipping = lines.length ? data.shipping : 0;
  const chosen = data.payments.find((m) => m.id === method && m.enabled) || data.payments.find((m) => m.enabled);

  const payTotal = subtotal + shipping;
  const setField = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const closePayment = () => {
    setPaying(false);
    setPayError("");
    setForm({ upi: "", card: "", exp: "", cvv: "", name: "" }); // don't keep card details around
  };
  const openPayment = () => {
    setPayError("");
    setPaying(true);
  };

  function validate() {
    if (chosen?.id === "upi") {
      return /^[\w.-]{2,}@[a-zA-Z]{2,}$/.test(form.upi.trim()) ? "" : "Enter a valid UPI ID, like name@bank.";
    }
    if (!/^\d{16}$/.test(form.card.replace(/\s/g, ""))) return "Card number must be 16 digits.";
    if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(form.exp)) return "Expiry must look like MM/YY.";
    if (!/^\d{3,4}$/.test(form.cvv)) return "CVV must be 3 or 4 digits.";
    if (!form.name.trim()) return "Enter the name on the card.";
    return "";
  }

  async function submitPayment() {
    const problem = validate();
    if (problem) return setPayError(problem);
    setPayError("");
    setBusy(true);
    await new Promise((r) => setTimeout(r, 1200)); // pretend the bank is thinking
    try {
      // Simulated declines, so you can demo a failed payment.
      if (chosen.id === "card" && form.card.replace(/\s/g, "") === "4000000000000002")
        throw new Error("Your card was declined. Try another card or payment method.");
      if (chosen.id === "upi" && form.upi.trim().toLowerCase().startsWith("fail@"))
        throw new Error("The UPI request was declined. Try again or pick another method.");

      // Only the method name goes to the server, never card or UPI details.
      const res = await fetch(`${API}/api/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: lines.map((l) => ({ id: l.id, qty: l.qty })),
          method: chosen.id,
          region,
          tier,
          visitor: VISITOR_ID,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Something went wrong.");
      setCart({});
      closePayment();
      setOpen(false);
      setReceipt({ id: json.order_id, total: json.total, method: chosen.label });
    } catch (e) {
      setPayError(e instanceof TypeError ? "Can't reach the server. Try again in a moment." : e.message);
    } finally {
      setBusy(false);
    }
  }

  const strip = data.sale
    ? `Flash sale is live: ${data.discount}% off everything`
    : tier === "gold"
    ? "Gold member: you get early access to every sale"
    : region === "IN"
    ? "Free delivery across India on orders above ₹999"
    : "Free shipping in the USA on orders over $25";

  return (
    <div className="shop">
      <div className="strip">{strip}</div>

      <header className="head">
        <div className="head-inner">
          <div className="logo">Toggle<span>Mart</span></div>
          <input className="search" placeholder="Search for products" value={query} onChange={(e) => setQuery(e.target.value)} />
          <label className="region">
            <span>{REGIONS[region].flag}</span>
            <select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region">
              {Object.entries(REGIONS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
          </label>
          <label className="region">
            <span>{tier === "gold" ? "👑" : "👤"}</span>
            <select value={tier} onChange={(e) => setTier(e.target.value)} aria-label="Membership">
              <option value="regular">Regular</option>
              <option value="gold">Gold member</option>
            </select>
          </label>
          <button className="cart-btn" onClick={() => setOpen(true)}>
            Cart
            {count > 0 && <span className="badge">{count}</span>}
          </button>
        </div>
        <nav className="chips">
          {categories.map((c) => (
            <button key={c} className={c === category ? "chip on" : "chip"} onClick={() => setCategory(c)}>{c}</button>
          ))}
        </nav>
      </header>

      <section className={data.sale ? "hero sale" : "hero"}>
        <div>
          <h1>{data.sale ? `Flash Sale. ${data.discount}% off.` : "New season, new gear."}</h1>
          <p>
            {data.sale
              ? `Live now for you in ${REGIONS[region].label}. Prices below are already reduced.`
              : "Headphones, wearables and everyday tech, delivered fast."}
          </p>
        </div>
        <div className="hero-art">{data.sale ? "⚡" : "🛍️"}</div>
      </section>

      <main className="wrap">
        <h2 className="section">{category === "All" ? "Top picks for you" : category}</h2>
        {shown.length === 0 && <p className="muted">No products match your search.</p>}
        <div className="grid">
          {shown.map((p) => (
            <article className="card" key={p.id}>
              {data.sale && <span className="off">-{data.discount}%</span>}
              <div className={`art a${p.id % 6}`}>{p.emoji}</div>
              <div className="info">
                <span className="cat">{p.category}</span>
                <h3>{p.name}</h3>
                <div className="rate"><span className="stars">{stars(p.rating)}</span> {p.rating}</div>
                <div className="prices">
                  <strong>{money(p.price)}</strong>
                  {data.sale && <s>{money(p.original)}</s>}
                </div>
                <button className="add" onClick={() => add(p)}>{data.experiment?.cta || "Add to cart"}</button>
              </div>
            </article>
          ))}
        </div>
      </main>

      <footer className="foot">
        <span className={error ? "dot bad" : "dot"} />
        {error
          ? "Can't reach the backend. Is uvicorn running?"
          : `Live flag check at ${updatedAt?.toLocaleTimeString() ?? "..."} (every ${POLL_MS / 1000}s)`}
        <div><a href="/#/admin">Staff sign in</a></div>
      </footer>

      {open && <div className="overlay" onClick={() => setOpen(false)} />}
      <aside className={open ? "drawer open" : "drawer"} aria-hidden={!open}>
        <div className="drawer-head">
          <h2>Your cart ({count})</h2>
          <button className="x" onClick={() => setOpen(false)} aria-label="Close cart">✕</button>
        </div>
        <div className="drawer-body">
          {lines.length === 0 && <p className="muted">Your cart is empty. Add something you like.</p>}
          {lines.map((l) => (
            <div className="line" key={l.id}>
              <div className={`mini a${l.id % 6}`}>{l.emoji}</div>
              <div className="l-info">
                <div className="l-name">{l.name}</div>
                <div className="l-price">{money(l.price)}</div>
                <div className="qty">
                  <button onClick={() => change(l.id, -1)}>-</button>
                  <span>{l.qty}</span>
                  <button onClick={() => change(l.id, 1)}>+</button>
                </div>
              </div>
              <strong>{money(l.price * l.qty)}</strong>
            </div>
          ))}

          {lines.length > 0 && (
            <div className="methods">
              <h3>Pay with</h3>
              {data.payments.map((m) => (
                <label key={m.id} className={m.enabled ? "method" : "method off"}>
                  <input
                    type="radio"
                    name="pay"
                    disabled={!m.enabled}
                    checked={chosen?.id === m.id}
                    onChange={() => setMethod(m.id)}
                  />
                  {m.label}
                  {!m.enabled && <em>Temporarily unavailable</em>}
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="drawer-foot">
          {!data.checkout && (
            <div className="notice">Checkout is paused for maintenance. Your cart is saved, please check back soon.</div>
          )}
          {payError && !paying && <div className="notice">{payError}</div>}
          {saved > 0 && <div className="saved">You save {money(saved)} with the flash sale</div>}
          <div className="row"><span>Subtotal</span><span>{money(subtotal)}</span></div>
          <div className="row">
            <span>Shipping</span>
            <span>{shipping === 0 ? (lines.length && tier === "gold" ? "Free for Gold" : "Free") : money(shipping)}</span>
          </div>
          <div className="total"><span>Total</span><strong>{money(subtotal + shipping)}</strong></div>
          <button className="pay" disabled={!lines.length || !data.checkout || !chosen} onClick={openPayment}>
            Continue to payment
          </button>
        </div>
      </aside>

      {paying && chosen && (
        <div className="modal-back" onClick={() => !busy && closePayment()}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="Payment" onClick={(e) => e.stopPropagation()}>
            <h2>Pay {money(payTotal)}</h2>
            <p className="demo">Demo payment: no real money moves. Please don't enter real card details.</p>
            <p className="muted small">Paying with {chosen.label}</p>

            {chosen.id === "upi" ? (
              <label className="field">
                UPI ID
                <input autoComplete="off" placeholder="name@bank" value={form.upi} onChange={(e) => setField("upi", e.target.value)} />
                <span className="hint">Try fail@upi to see a declined payment.</span>
              </label>
            ) : (
              <>
                <label className="field">
                  Card number
                  <input
                    autoComplete="off"
                    inputMode="numeric"
                    placeholder="4242 4242 4242 4242"
                    value={form.card}
                    onChange={(e) =>
                      setField("card", e.target.value.replace(/\D/g, "").slice(0, 16).replace(/(.{4})/g, "$1 ").trim())
                    }
                  />
                  <span className="hint">Test card 4242 4242 4242 4242. Use 4000 0000 0000 0002 to see a decline.</span>
                </label>
                <div className="two">
                  <label className="field">
                    Expiry
                    <input
                      autoComplete="off"
                      inputMode="numeric"
                      placeholder="MM/YY"
                      value={form.exp}
                      onChange={(e) => {
                        const d = e.target.value.replace(/\D/g, "").slice(0, 4);
                        setField("exp", d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d);
                      }}
                    />
                  </label>
                  <label className="field">
                    CVV
                    <input autoComplete="off" inputMode="numeric" placeholder="123" value={form.cvv} onChange={(e) => setField("cvv", e.target.value.replace(/\D/g, "").slice(0, 4))} />
                  </label>
                </div>
                <label className="field">
                  Name on card
                  <input autoComplete="off" placeholder="Your name" value={form.name} onChange={(e) => setField("name", e.target.value)} />
                </label>
              </>
            )}

            {payError && <div className="notice">{payError}</div>}
            <button className="pay" disabled={busy} onClick={submitPayment}>
              {busy ? "Processing..." : `Pay ${money(payTotal)}`}
            </button>
            <button className="cancel" disabled={busy} onClick={closePayment}>Cancel</button>
          </div>
        </div>
      )}

      {receipt && (
        <div className="modal-back" onClick={() => setReceipt(null)}>
          <div className="modal receipt" role="dialog" aria-modal="true" aria-label="Order confirmation" onClick={(e) => e.stopPropagation()}>
            <div className="tick">✓</div>
            <h2>Payment successful</h2>
            <p className="muted">
              Order {receipt.id} · {money(receipt.total)} paid with {receipt.method}
            </p>
            <button className="pay" onClick={() => setReceipt(null)}>Continue shopping</button>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}