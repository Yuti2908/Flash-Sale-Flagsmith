import { useEffect, useState } from "react";

const API = "http://127.0.0.1:8000";

const show = (flag, s) =>
  flag === "discount_percent" ? `${s.value ?? "?"}%` : s.enabled ? "ON" : "OFF";

export default function Copilot({ token, onExpired }) {
  const [prompt, setPrompt] = useState("");
  const [examples, setExamples] = useState([]);
  const [canApply, setCanApply] = useState(true);
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [error, setError] = useState("");

  async function api(path, body) {
    let res;
    try {
      res = await fetch(`${API}/api/admin/copilot${path}`, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error("Can't reach the server. Is uvicorn running?");
    }
    if (res.status === 401) {
      onExpired();
      throw new Error("Your session expired.");
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.detail || "Something went wrong.");
    return json;
  }

  useEffect(() => {
    api("/examples")
      .then((j) => {
        setExamples(j.examples || []);
        setCanApply(j.can_apply);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function ask(text) {
    const q = (text ?? prompt).trim();
    if (!q || busy) return;
    setPrompt(q);
    setBusy(true);
    setError("");
    setProposal(null);
    setReceipt(null);
    try {
      setProposal(await api("/propose", { prompt: q }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    setBusy(true);
    setError("");
    try {
      const json = await api("/apply", { id: proposal.id });
      setReceipt({ results: json.results, summary: proposal.summary });
      setProposal(null);
    } catch (e) {
      setError(e.message);
      setProposal(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="copilot">
      <h2>Ops Copilot</h2>
      <p className="muted">
        Describe a problem or a goal. The copilot proposes one change, and nothing is applied until you approve it.
      </p>

      <div className="ask">
        <textarea
          rows={2}
          maxLength={300}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder='For example: "UPI payments are failing for India, contain it"'
          aria-label="Describe the problem or goal"
        />
        <button className="pay" disabled={busy || !prompt.trim()} onClick={() => ask()}>
          {busy ? "Working..." : "Ask copilot"}
        </button>
      </div>

      <div className="examples">
        {examples.map((e) => (
          <button key={e} className="eg" disabled={busy} onClick={() => ask(e)}>
            {e}
          </button>
        ))}
      </div>

      {!canApply && (
        <div className="notice">
          Proposals work, but applying them needs FLAGSMITH_ADMIN_KEY, FLAGSMITH_ENV_KEY and FLAGSMITH_PROJECT_ID in
          backend/.env.
        </div>
      )}
      {error && <div className="notice">{error}</div>}

      {proposal && (
        <div className="proposal">
          <div className="p-head">
            <strong>{proposal.summary || "Proposal"}</strong>
            <span className={`risk ${proposal.risk}`}>{proposal.risk} risk</span>
          </div>
          {proposal.reasoning && <p className="muted">{proposal.reasoning}</p>}

          {proposal.changes.length === 0 ? (
            <p>
              No change proposed. Either nothing needs changing, or this needs a person in the Flagsmith dashboard
              (for example editing a segment).
            </p>
          ) : (
            <div className="table-wrap">
              <table className="matrix">
                <thead>
                  <tr><th>Flag</th><th>Now</th><th>After approval</th></tr>
                </thead>
                <tbody>
                  {proposal.changes.map((c) => (
                    <tr key={c.flag}>
                      <td className="fname">{c.flag}</td>
                      <td>{show(c.flag, c.before)}</td>
                      <td className="hit">{show(c.flag, c.after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="p-actions">
            {proposal.changes.length > 0 && (
              <button className="pay" disabled={busy} onClick={approve}>
                {busy ? "Applying..." : "Approve and apply"}
              </button>
            )}
            <button className="cancel" disabled={busy} onClick={() => setProposal(null)}>Dismiss</button>
            <span className="src">{proposal.source}</span>
          </div>
        </div>
      )}

      {receipt && (
        <div className="receipt-box">
          <strong>Applied: {receipt.summary}</strong>
          {receipt.results.map((r) => (
            <div key={r.flag} className={r.ok ? "r-ok" : "r-bad"}>
              {r.ok
                ? `${r.flag} is now ${r.flag === "discount_percent" ? `${r.now.value}%` : r.now.enabled ? "ON" : "OFF"} (read back from Flagsmith)`
                : `${r.flag}: ${r.error}`}
            </div>
          ))}
          <p className="muted">The shop picks this up within a few seconds, and the table above refreshes on its own.</p>
        </div>
      )}
    </section>
  );
}