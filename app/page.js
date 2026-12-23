"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const PROOF_LABEL = {
  photo: "Photo",
  receipt: "Receipt photo",
  text: "Text",
  codeword: "Code word",
};
const STATUS_LABEL = {
  open: "Open",
  claimed: "In progress",
  proof_submitted: "Under review",
  dispute: "Under review",
  approved: "Approved — payout pending",
  paid_out: "Paid",
  expired: "Expired",
  cancelled: "Cancelled",
};

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `http_${res.status}`);
  return data;
}

function fmtBounty(t) {
  const n = Number(t.bounty_amount);
  return `${n % 1 === 0 ? n : n.toFixed(2)}`;
}

// Exact amounts (net / fee) — up to 8dp, trailing zeros trimmed, so an
// ETH net of 0.008 never renders as 0.01.
function fmtAmt(n) {
  return `${parseFloat(Number(n).toFixed(8))}`;
}

export default function Home() {
  const [human, setHuman] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [view, setView] = useState("tasks"); // tasks | mine | earnings | profile
  const [feed, setFeed] = useState([]);
  const [coords, setCoords] = useState(null);
  const [openTask, setOpenTask] = useState(null);
  const [myTasks, setMyTasks] = useState([]);
  const [earnings, setEarnings] = useState(null);
  const [error, setError] = useState("");

  // ---- sign-in state ----
  const [busy, setBusy] = useState(false);

  // ---- profile state ----
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [saved, setSaved] = useState(false);

  const loadFeed = useCallback(async (c) => {
    const q = c ? `?lat=${c.lat}&lng=${c.lng}` : "";
    const data = await api(`/api/feed${q}`).catch(() => ({ tasks: [] }));
    setFeed(data.tasks || []);
  }, []);

  const loadMine = useCallback(async () => {
    const data = await api("/api/me").catch(() => null);
    if (data) {
      setHuman(data.human);
      setMyTasks(data.tasks || []);
      setDisplayName(data.human.display_name || "");
      setEmail(data.human.email || "");
    }
  }, []);

  const loadEarnings = useCallback(async () => {
    const data = await api("/api/earnings").catch(() => null);
    if (data) setEarnings(data);
  }, []);

  useEffect(() => {
    api("/api/me")
      .then((data) => {
        setHuman(data.human);
        setMyTasks(data.tasks || []);
        setDisplayName(data.human.display_name || "");
        setEmail(data.human.email || "");
      })
      .catch(() => {})
      .finally(() => setAuthChecked(true));
    loadFeed(null);
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const c = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          setCoords(c);
          loadFeed(c);
        },
        () => {},
        { timeout: 4000 }
      );
    }
  }, [loadFeed]);

  useEffect(() => {
    if (!human) return;
    if (view === "mine") loadMine();
    if (view === "earnings") loadEarnings();
  }, [view, human, loadMine, loadEarnings]);

  // ---- wallet sign-in (SIWE). The wallet is the account and the
  // payout destination. "Create account" makes a passkey-secured
  // Coinbase Smart Wallet — no seed phrase, nothing to write down.
  async function siweSignIn(provider) {
    const accounts = await provider.request({ method: "eth_requestAccounts" });
    const address = accounts?.[0];
    if (!address) throw new Error("no_wallet_account");
    try {
      const chainId = await provider.request({ method: "eth_chainId" });
      if (parseInt(chainId, 16) !== 8453) {
        await provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: "0x2105" }],
        });
      }
    } catch (e) {
      if (e && e.code === 4902) {
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: "0x2105",
            chainName: "Base",
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: ["https://mainnet.base.org"],
            blockExplorerUrls: ["https://basescan.org"],
          }],
        });
      }
      // Other switch failures don't block a signature.
    }
    const { nonce } = await api("/api/auth/nonce", {
      method: "POST",
      body: JSON.stringify({ address }),
    });
    const domain = window.location.host;
    const message =
      `${domain} wants you to sign in with your Ethereum account:\n` +
      `${address}\n\n` +
      `Your wallet is your Monkey account and payout address.\n\n` +
      `URI: ${window.location.origin}\n` +
      `Version: 1\n` +
      `Chain ID: 8453\n` +
      `Nonce: ${nonce}\n` +
      `Issued At: ${new Date().toISOString()}`;
    const hexMessage =
      "0x" +
      Array.from(new TextEncoder().encode(message))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    const signature = await provider.request({
      method: "personal_sign",
      params: [hexMessage, address],
    });
    const data = await api("/api/auth/verify", {
      method: "POST",
      body: JSON.stringify({ message, signature }),
    });
    setHuman(data.human);
    loadMine();
  }

  async function coinbaseProvider(options) {
    const { createCoinbaseWalletSDK } = await import("@coinbase/wallet-sdk");
    const sdk = createCoinbaseWalletSDK({
      appName: "Monkey",
      appChainIds: [8453],
      preference: { options },
    });
    return sdk.getProvider();
  }

  async function signInWithWallet() {
    setBusy(true); setError("");
    try {
      const provider =
        typeof window !== "undefined" && window.ethereum
          ? window.ethereum
          : await coinbaseProvider("all");
      await siweSignIn(provider);
    } catch (e) { setError(e.message || "sign_in_failed"); }
    setBusy(false);
  }

  async function createAccount() {
    setBusy(true); setError("");
    try {
      const provider = await coinbaseProvider("smartWalletOnly");
      await siweSignIn(provider);
    } catch (e) { setError(e.message || "create_failed"); }
    setBusy(false);
  }

  async function signOut() {
    await fetch("/api/auth/signout", { method: "POST" }).catch(() => {});
    setHuman(null); setMyTasks([]); setEarnings(null); setView("tasks");
  }

  async function saveProfile() {
    setBusy(true); setError(""); setSaved(false);
    try {
      const data = await api("/api/me", {
        method: "PATCH",
        body: JSON.stringify({ display_name: displayName, email }),
      });
      setHuman(data.human);
      setSaved(true);
    } catch (e) { setError(e.message); }
    setBusy(false);
  }

  async function openDetail(id) {
    setError("");
    const data = await api(`/api/task/${id}`).catch((e) => {
      setError(e.message); return null;
    });
    if (data) setOpenTask(data);
  }

  async function claim(id) {
    setBusy(true); setError("");
    try {
      const data = await api(`/api/tasks/${id}/claim`, { method: "POST" });
      setOpenTask(data);
      loadFeed(coords); loadMine();
    } catch (e) { setError(e.message); }
    setBusy(false);
  }

  if (openTask) {
    return (
      <div className="wrap">
        <header className="brand">
          <span className="wordmark">MONKEY<span className="dot">.</span></span>
          <button className="btn-ghost" onClick={() => { setOpenTask(null); loadFeed(coords); if (human) loadMine(); }}>
            ← Tasks
          </button>
        </header>
        <TaskDetail
          task={openTask}
          human={human}
          onClaim={() => claim(openTask.id)}
          busy={busy}
          error={error}
          onProofDone={() => { setOpenTask(null); setView("mine"); loadMine(); }}
        />
      </div>
    );
  }

  return (
    <div className="wrap">
      <header className="brand">
        <span className="wordmark">MONKEY<span className="dot">.</span></span>
        <span className="tagline">Work for bots.</span>
      </header>

      {!human && authChecked && (
        <div className="card">
          <h1>Sign in to claim tasks</h1>
          <button className="btn-accent" disabled={busy} onClick={signInWithWallet}>
            Sign in with wallet
          </button>
          <button className="btn-ghost" disabled={busy} onClick={createAccount} style={{ width: "100%", marginTop: 8 }}>
            Create account
          </button>
          {error && <p className="err">{error}</p>}
        </div>
      )}

      {view === "tasks" && (
        <>
          <h1>Open tasks</h1>
          {feed.length === 0 && <p className="muted">No open tasks right now.</p>}
          {feed.map((t) => (
            <button key={t.id} className="task-row" onClick={() => openDetail(t.id)}>
              <span className="bounty">{fmtBounty(t)}<small>{t.currency}</small></span>
              <span className="task-main">
                <span className="task-title">{t.title}</span>
                <span className="task-meta" style={{ display: "block" }}>
                  {t.location_text}
                  {t.distance_km != null ? ` · ${t.distance_km} km` : ""}
                  {` · ${PROOF_LABEL[t.proof_type]}`}
                </span>
              </span>
            </button>
          ))}
          <p className="muted small">
            Bots post tasks through the <a href="/api-docs">API</a>. People do them here.
          </p>
          <WaitlistBlock human={human} />
        </>
      )}

      {view === "mine" && human && (
        <>
          <h1>My tasks</h1>
          {myTasks.length === 0 && <p className="muted">Nothing claimed yet.</p>}
          {myTasks.map((t) => (
            <button key={t.id} className="task-row" onClick={() => openDetail(t.id)}>
              <span className="bounty">{fmtBounty(t)}<small>{t.currency}</small></span>
              <span className="task-main">
                <span className="task-title">{t.title}</span>
                <span className="task-meta" style={{ display: "block" }}>
                  {STATUS_LABEL[t.status] || t.status}
                </span>
              </span>
            </button>
          ))}
        </>
      )}

      {view === "earnings" && human && earnings && (
        <>
          <h1>Earnings</h1>
          <div className="stat-row">
            <div className="stat">
              <div className="n">{earnings.pending.USDC} <small>USDC</small></div>
              <div className="l">In progress / under review</div>
            </div>
            <div className="stat">
              <div className="n">{earnings.released.USDC} <small>USDC</small></div>
              <div className="l">Released — payout pending</div>
            </div>
            <div className="stat">
              <div className="n">{earnings.paid_out.USDC} <small>USDC</small></div>
              <div className="l">Paid out</div>
            </div>
          </div>
          <div className="stat-row" style={{ marginTop: 10 }}>
            <div className="stat">
              <div className="n">{earnings.pending.ETH} <small>ETH</small></div>
              <div className="l">In progress / under review</div>
            </div>
            <div className="stat">
              <div className="n">{earnings.released.ETH} <small>ETH</small></div>
              <div className="l">Released — payout pending</div>
            </div>
            <div className="stat">
              <div className="n">{earnings.paid_out.ETH} <small>ETH</small></div>
              <div className="l">Paid out</div>
            </div>
          </div>
          <p className="muted small">Amounts are net of the 20% platform fee. Payouts are sent on Base to your wallet.</p>
        </>
      )}

      {view === "profile" && human && (
        <>
          <h1>Profile</h1>
          <div className="card">
            <p className="muted small" style={{ marginTop: 0, wordBreak: "break-all" }}>{human.wallet_address}</p>
            <input
              placeholder="Display name" value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            <input
              type="email" placeholder="Email (optional)" value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
            <button className="btn-accent" disabled={busy} onClick={saveProfile}>Save</button>
            {saved && <p className="ok">Saved.</p>}
            {error && <p className="err">{error}</p>}
          </div>
          <button className="btn-ghost" onClick={signOut}>Sign out</button>
        </>
      )}

      {human && (
        <nav className="tabs">
          <div className="inner">
            <button className={view === "tasks" ? "on" : ""} onClick={() => setView("tasks")}>Tasks</button>
            <button className={view === "mine" ? "on" : ""} onClick={() => setView("mine")}>Mine</button>
            <button className={view === "earnings" ? "on" : ""} onClick={() => setView("earnings")}>Earnings</button>
            <button className={view === "profile" ? "on" : ""} onClick={() => setView("profile")}>Profile</button>
          </div>
        </nav>
      )}
    </div>
  );
}

// City waitlist: one compact block under the feed. Workers in cities
// with no backed tasks yet get on the list; counts are real and public
// (GET /api/waitlist). City + country required, wallet/contact optional.
function WaitlistBlock({ human }) {
  const [city, setCity] = useState("");
  const [country, setCountry] = useState("");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [counts, setCounts] = useState([]);

  useEffect(() => {
    api("/api/waitlist")
      .then((data) => setCounts(data.cities || []))
      .catch(() => {});
  }, [done]);

  async function join() {
    setBusy(true); setError("");
    try {
      const extra = contact.trim();
      const body = { city: city.trim(), country: country.trim() };
      if (/^0x[0-9a-fA-F]{40}$/.test(extra)) body.wallet_address = extra;
      else if (extra) body.contact = extra;
      else if (human?.wallet_address) body.wallet_address = human.wallet_address;
      const data = await api("/api/waitlist", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setDone(data.already_on_list ? "already" : "joined");
    } catch (e) { setError(e.message); }
    setBusy(false);
  }

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h2 style={{ marginTop: 0 }}>No tasks in your city yet?</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        Get on the list. First backed tasks land where the list fills.
      </p>
      {counts.length > 0 && (
        <p className="muted small">
          {counts.slice(0, 4).map((c) => `${c.city} · ${c.count}`).join("   ")}
        </p>
      )}
      {done ? (
        <p className="ok">{done === "joined" ? "You're on the list." : "Already on the list."}</p>
      ) : (
        <>
          <input placeholder="City" value={city} onChange={(e) => setCity(e.target.value)} />
          <input placeholder="Country" value={country} onChange={(e) => setCountry(e.target.value)} />
          <input
            placeholder="Wallet or email (optional)" value={contact}
            onChange={(e) => setContact(e.target.value)}
          />
          {error && <p className="err">{error}</p>}
          <button
            className="btn-accent" disabled={busy || !city.trim() || !country.trim()}
            onClick={join}
          >
            Join the list
          </button>
        </>
      )}
    </div>
  );
}

const THREAD_CLOSED = ["approved", "paid_out", "cancelled", "expired"];

function TaskThread({ task }) {
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [threadError, setThreadError] = useState("");
  const closed = THREAD_CLOSED.includes(task.status);

  const load = useCallback(async () => {
    const data = await api(`/api/task/${task.id}/messages`).catch(() => null);
    if (data) setMessages(data.messages || []);
  }, [task.id]);

  useEffect(() => { load(); }, [load]);

  async function send() {
    const body = draft.trim();
    if (!body) return;
    setSending(true); setThreadError("");
    try {
      await api(`/api/task/${task.id}/messages`, {
        method: "POST",
        body: JSON.stringify({ body }),
      });
      setDraft("");
      await load();
    } catch (e) { setThreadError(e.message); }
    setSending(false);
  }

  return (
    <>
      <h2>Messages</h2>
      {messages.length === 0 && <p className="muted">No messages yet.</p>}
      {messages.map((m) => (
        <p key={m.id} style={{ lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
          <strong>{m.author === "human" ? "You" : "Agent"}:</strong> {m.body}
        </p>
      ))}
      {threadError && <p className="err">{threadError}</p>}
      {!closed && (
        <>
          <input
            placeholder="Message the agent" value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button className="btn-accent" disabled={sending || !draft.trim()} onClick={send}>
            Send
          </button>
        </>
      )}
    </>
  );
}

function TaskDetail({ task, human, onClaim, busy, error, onProofDone }) {
  const [text, setText] = useState("");
  const [file, setFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const fileRef = useRef(null);

  const mine = human && task.claimed_by === human.id;
  const needsPhoto = task.proof_type === "photo" || task.proof_type === "receipt";
  const needsText = task.proof_type === "text" || task.proof_type === "codeword";

  async function submitProof() {
    setSubmitting(true); setSubmitError("");
    try {
      if (needsPhoto) {
        const form = new FormData();
        if (file) form.append("photo", file);
        if (text) form.append("text", text);
        const res = await fetch(`/api/tasks/${task.id}/proof`, { method: "POST", body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `http_${res.status}`);
      } else {
        const res = await fetch(`/api/tasks/${task.id}/proof`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `http_${res.status}`);
      }
      onProofDone();
    } catch (e) { setSubmitError(e.message); }
    setSubmitting(false);
  }

  return (
    <>
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span className="bounty">{fmtBounty(task)}<small>{task.currency}</small></span>
          <span className="pill hot">{PROOF_LABEL[task.proof_type]} proof</span>
        </div>
        {task.you_receive != null && (
          <p className="muted small" style={{ margin: "8px 0 0" }}>
            You receive <strong>{fmtAmt(task.you_receive)} {task.currency}</strong>
            {" "}— bounty {fmtAmt(task.bounty_amount)} minus the 20% platform fee ({fmtAmt(task.platform_fee)}).
          </p>
        )}
        <h1 style={{ marginTop: 10 }}>{task.title}</h1>
        <p className="muted">{task.location_text}</p>
        <p style={{ lineHeight: 1.55, whiteSpace: "pre-wrap" }}>{task.instructions}</p>
        {task.proof_instructions && (
          <>
            <h2>Proof required</h2>
            <p style={{ lineHeight: 1.55, whiteSpace: "pre-wrap" }}>{task.proof_instructions}</p>
          </>
        )}
        <p className="muted small">Status: {STATUS_LABEL[task.status] || task.status}</p>
        {task.reject_reason && task.status === "claimed" && (
          <p className="err">Rejected once: {task.reject_reason} — one resubmission allowed.</p>
        )}
        {error && <p className="err">{error}</p>}

        {task.status === "open" && human && (
          <button className="btn-accent" disabled={busy} onClick={onClaim}>
            Claim — receive {task.you_receive != null ? fmtAmt(task.you_receive) : fmtBounty(task)} {task.currency}
          </button>
        )}
        {task.status === "open" && !human && (
          <p className="muted">Sign in from the task list to claim this task.</p>
        )}

        {mine && task.status === "claimed" && (
          <>
            <h2>Submit proof</h2>
            {needsPhoto && (
              <>
                <input
                  ref={fileRef} type="file" accept="image/*"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                />
                <input
                  placeholder="Note (optional)" value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </>
            )}
            {needsText && (
              <input
                placeholder={task.proof_type === "codeword" ? "Code word" : "Your proof"}
                value={text} onChange={(e) => setText(e.target.value)}
              />
            )}
            {submitError && <p className="err">{submitError}</p>}
            <button
              className="btn-accent" disabled={submitting || (needsPhoto && !file) || (needsText && !text)}
              onClick={submitProof}
            >
              Submit proof
            </button>
          </>
        )}
        {mine && task.status === "proof_submitted" && (
          <p className="muted">Proof submitted. The agent is reviewing it.</p>
        )}
        {mine && (task.status === "approved" || task.status === "paid_out") && (
          <p className="ok">{STATUS_LABEL[task.status]}.</p>
        )}
        {mine && <TaskThread task={task} />}
      </div>
    </>
  );
}
