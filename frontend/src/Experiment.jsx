import { useEffect, useState } from "react";

const API = "http://127.0.0.1:8000";
const pct = (n) => `${(Number(n || 0) * 100).toFixed(1)}%`;

export default function Experiment({ token, onExpired }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stopped = false;
    async function load() {
      try {
        const res = await fetch(`${API}/api/admin/experiment`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) return onExpired?.();
        const json = await res.json();
        if (!res.ok) throw new Error(json.detail || "Could not load experiment stats.");
        if (!stopped) { setData(json); setError(""); }
      } catch (e) {
        if (!stopped) setError(e.message || "Could not load experiment stats.");
      }
    }
    load();
    const timer = setInterval(load, 4000);
    return () => { stopped = true; clearInterval(timer); };
  }, [token, onExpired]);

  return (
    <section className="copilot">
      <h2>A/B test: product-card CTA</h2>
      <p className="muted">
        Hypothesis: adding delivery reassurance to the Add to cart button increases cart additions.
        Assignment and conversion events are sent to Flagsmith using one persistent anonymous visitor ID.
      </p>
      {error && <div className="notice">{error}</div>}
      {!data && !error && <p className="muted">Loading experiment diagnostics…</p>}
      {data && (
        <>
          <p className="muted">Flag: <code>{data.flag}</code></p>
          <div className="table-wrap">
            <table className="matrix">
              <thead><tr><th>Variant</th><th>Visitors</th><th>Add to cart</th><th>Local rate</th></tr></thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.variant}>
                    <td>{row.label}</td><td>{row.visitors}</td><td>{row.add_to_cart}</td><td className="hit">{pct(row.rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.relative_lift !== null && data.relative_lift !== undefined && (
            <p className="muted">Local relative difference for “Ships today”: {data.relative_lift >= 0 ? "+" : ""}{(data.relative_lift * 100).toFixed(1)}%</p>
          )}
          <p className="muted small">
            Important: these are process-local diagnostic counts, reset when the backend restarts. They are not
            statistical results. Use the Flagsmith Experiments dashboard as the source of truth.
          </p>
        </>
      )}
    </section>
  );
}
