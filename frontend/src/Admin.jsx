import { useEffect, useState } from "react";
import Copilot from "./Copilot";
import Experiment from "./Experiment";

const API = "http://127.0.0.1:8000";

const show = (f) => (f ? `${f.enabled ? "ON" : "OFF"}${f.value ? ` · ${f.value}` : ""}` : "-");
const differs = (f, d) => f && d && (f.enabled !== d.enabled || String(f.value ?? "") !== String(d.value ?? ""));

export default function Admin() {
  const [token, setToken] = useState(sessionStorage.getItem("adminToken") || "");
  const [form, setForm] = useState({ username: "", password: "" });
  const [msg, setMsg] = useState("");
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");

  const signOut = (note = "") => {
    sessionStorage.removeItem("adminToken");
    setToken("");
    setData(null);
    setMsg(note);
  };

  async function signIn(e) {
    e.preventDefault();
    setMsg("");
    try {
      const res = await fetch(`${API}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const json = await res.json();
      if (!res.ok) return setMsg(json.detail || "Sign in failed.");
      sessionStorage.setItem("adminToken", json.token);
      setToken(json.token);
    } catch {
      setMsg("Can't reach the server. Is uvicorn running?");
    }
  }

  useEffect(() => {
    if (!token) return;
    let stop = false;
    async function load() {
      try {
        const res = await fetch(`${API}/api/admin/inspector`, { headers: { Authorization: `Bearer ${token}` } });
        if (res.status === 401) return signOut("Your session expired. Please sign in again.");
        const json = await res.json();
        if (!res.ok) {
          if (!stop) setLoadError(json.detail || "Could not load flags.");
          return;
        }
        if (!stop) {
          setLoadError("");
          setData(json);
        }
      } catch {
        /* keep the last data on screen */
      }
    }
    load();
    const id = setInterval(load, 4000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [token]);

  if (!token) {
    return (
      <div className="admin-login">
        <form onSubmit={signIn} className="login-card">
          <h1>Staff sign in</h1>
          <p className="muted">Flag inspector for ToggleMart staff.</p>
          <input placeholder="Username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <input type="password" placeholder="Password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          {msg && <div className="notice">{msg}</div>}
          <button className="pay" type="submit">Sign in</button>
          <a href="/#/">Back to the shop</a>
        </form>
      </div>
    );
  }

  const names = data ? Object.keys(data.defaults) : [];
  return (
    <div className="admin">
      <div className="admin-top">
        <h1>Flag inspector</h1>
        <div>
          <a href="/#/">View shop</a>
          <button className="signout" onClick={() => signOut()}>Sign out</button>
        </div>
      </div>
      <p className="muted">
        What each kind of shopper gets right now, refreshed every 4 seconds. Highlighted cells differ from the
        environment default, which means a segment rule is targeting that shopper.
      </p>
      {loadError && <div className="notice">{loadError}</div>}
      {!data && !loadError && <p>Loading flags...</p>}
      {data && (
        <div className="table-wrap">
          <table className="matrix">
            <thead>
              <tr>
                <th>Flag</th>
                <th>Default</th>
                {data.columns.map((c) => (
                  <th key={c.region + c.tier}>{c.region} · {c.tier}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {names.map((n) => (
                <tr key={n}>
                  <td className="fname">{n}</td>
                  <td>{show(data.defaults[n])}</td>
                  {data.columns.map((c) => {
                    const f = c.flags[n];
                    return (
                      <td key={c.region + c.tier} className={differs(f, data.defaults[n]) ? "hit" : ""}>
                        {show(f)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Experiment token={token} onExpired={() => signOut("Your session expired. Please sign in again.")} />
      <Copilot token={token} onExpired={() => signOut("Your session expired. Please sign in again.")} />
    </div>
  );
}