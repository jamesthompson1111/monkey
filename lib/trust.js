// Trust layer v1 (Dec 23, 2026): tiers, flags, freezes.
//
// Every agent and human carries a trust tier COMPUTED from its stored
// record by the pure functions below — completed tasks, completed
// volume (USDC bounties), dispute signals, account age. The
// trust_tier column on monkey_agents / monkey_humans is only a cache
// of the last computed earned tier; enforcement always recomputes.
//
// Caps are enforced at the two moments money or work commits: task
// creation (agents) and claim (humans). Money caps are denominated in
// USDC terms and compared numerically against the amount in the
// task's own currency (ETH bounties are numerically tiny and pass the
// numeric caps; counts and concurrency caps are currency-blind).
// Volume credit toward promotion counts USDC bounties only — ETH
// tasks count toward completed-task counts.
//
// Flags never auto-punish in v1, with ONE exception: an identity with
// an unresolved SEVERE flag is frozen — its effective tier is 0 —
// until the operator resolves the flag. Flags surface through the
// operator-only /api/operator/trust-flags endpoints.

import { insert, select, update } from "./supabase";
import { money } from "./util";

export const AGENT_TIERS = [
  { tier: 0, name: "new", max_bounty: 50, max_open: 5, daily_post_cap: 150 },
  {
    tier: 1, name: "established", max_bounty: 250, max_open: 10,
    daily_post_cap: 1000, requires: { completed: 5, volume: 250 },
  },
  {
    tier: 2, name: "trusted", max_bounty: 1000, max_open: 25,
    daily_post_cap: 5000,
    requires: { completed: 25, volume: 2500, age_days: 14, clean: true },
  },
  {
    tier: 3, name: "operator-grade", max_bounty: 5000, max_open: 100,
    daily_post_cap: 25000,
    requires: { completed: 100, volume: 25000, age_days: 60, clean: true },
  },
];

export const HUMAN_TIERS = [
  { tier: 0, name: "new", max_concurrent_claims: 2, max_claim_bounty: 50 },
  {
    tier: 1, name: "established", max_concurrent_claims: 5,
    max_claim_bounty: 250, requires: { completed: 5, volume: 250 },
  },
  {
    tier: 2, name: "trusted", max_concurrent_claims: 10,
    max_claim_bounty: 1000,
    requires: { completed: 25, volume: 2500, age_days: 14, clean: true },
  },
  {
    tier: 3, name: "operator-grade", max_concurrent_claims: 25,
    max_claim_bounty: 5000,
    requires: { completed: 100, volume: 25000, age_days: 60, clean: true },
  },
];

const COMPLETED = ["approved", "paid_out"];
const OPEN_STATES = ["open", "claimed", "proof_submitted", "dispute"];
const ACTIVE_CLAIMS = ["claimed", "proof_submitted", "dispute"];
const DAY_MS = 24 * 3600 * 1000;

function ageDays(createdAt) {
  if (!createdAt) return 0;
  return Math.max(0, (Date.now() - new Date(createdAt).getTime()) / DAY_MS);
}

// "Clean" for the upper tiers: the identity's dispute rate stays low.
// Agents dispute proof (resubmissions); humans get finally rejected.
function agentClean(stats) {
  const decided = stats.completed + stats.disputed;
  return decided === 0 || stats.disputed / decided <= 0.25;
}
function humanClean(stats) {
  const decided = stats.completed + stats.final_rejects;
  return decided === 0 || stats.final_rejects / decided <= 0.2;
}

function tierFor(ladder, stats, clean) {
  let earned = 0;
  for (const level of ladder) {
    const req = level.requires;
    if (!req) {
      earned = level.tier;
      continue;
    }
    if (stats.completed < req.completed) break;
    if (stats.volume < req.volume) break;
    if (req.age_days && stats.age_days < req.age_days) break;
    if (req.clean && !clean) break;
    earned = level.tier;
  }
  return earned;
}

const TASK_STAT_FIELDS =
  "id,status,bounty_amount,currency,agent_id,claimed_by,resubmissions," +
  "created_at,approved_at,proof_submitted_at";

async function statRows(filter) {
  return select(
    "monkey_tasks",
    `${filter}&select=${TASK_STAT_FIELDS}&order=created_at.desc&limit=1000`
  );
}

export async function agentStats(agent) {
  const rows = await statRows(`agent_id=eq.${agent.id}`);
  const today = new Date().toISOString().slice(0, 10);
  const stats = {
    completed: 0, volume: 0, disputed: 0, open_count: 0,
    posted_today: {},
    age_days: ageDays(agent.created_at),
  };
  for (const t of rows) {
    if (COMPLETED.includes(t.status)) {
      stats.completed += 1;
      if (t.currency === "USDC") stats.volume = money(stats.volume + Number(t.bounty_amount));
    }
    if ((t.resubmissions || 0) > 0) stats.disputed += 1;
    if (OPEN_STATES.includes(t.status)) stats.open_count += 1;
    if ((t.created_at || "").slice(0, 10) === today) {
      const c = t.currency;
      stats.posted_today[c] = money((stats.posted_today[c] || 0) + Number(t.bounty_amount));
    }
  }
  return stats;
}

export async function humanStats(human) {
  const rows = await statRows(`claimed_by=eq.${human.id}`);
  const stats = {
    completed: 0, volume: 0, final_rejects: 0, concurrent_claims: 0,
    age_days: ageDays(human.created_at),
  };
  for (const t of rows) {
    if (COMPLETED.includes(t.status)) {
      stats.completed += 1;
      if (t.currency === "USDC") stats.volume = money(stats.volume + Number(t.bounty_amount));
    }
    if (t.status === "cancelled") stats.final_rejects += 1;
    if (ACTIVE_CLAIMS.includes(t.status)) stats.concurrent_claims += 1;
  }
  return stats;
}

// ---- Flags ----------------------------------------------------------

export async function createFlag({
  subject_kind, subject_id, subject_id_2 = null, flag_kind, severity,
  evidence = {}, task_id = null,
}) {
  return insert("monkey_trust_flags", {
    subject_kind, subject_id, subject_id_2, flag_kind, severity,
    evidence, task_id,
  });
}

export function flagView(row) {
  if (!row) return null;
  return {
    id: row.id,
    subject_kind: row.subject_kind,
    subject_id: row.subject_id,
    subject_id_2: row.subject_id_2 || null,
    flag_kind: row.flag_kind,
    severity: row.severity,
    evidence: row.evidence || {},
    task_id: row.task_id || null,
    created_at: row.created_at,
    resolved_at: row.resolved_at || null,
    resolved_by: row.resolved_by || null,
  };
}

// Unresolved severe flags touching an identity — directly, or as
// either member of a flagged pair.
export async function severeFlagsFor(kind, id) {
  const rows = await select(
    "monkey_trust_flags",
    "severity=eq.severe&resolved_at=is.null&select=*&order=created_at.desc&limit=100"
  );
  return rows.filter(
    (r) =>
      (r.subject_kind === kind && r.subject_id === id) ||
      (r.subject_kind === "pair" &&
        (r.subject_id === id || r.subject_id_2 === id))
  );
}

// ---- Effective trust --------------------------------------------------

async function effectiveTrust(kind, identity, stats, earned) {
  const severe = await severeFlagsFor(kind, identity.id);
  const frozen = severe.length > 0;
  const ladder = kind === "agent" ? AGENT_TIERS : HUMAN_TIERS;
  const effective = frozen ? 0 : earned;
  const view = {
    kind,
    tier: earned,
    effective_tier: effective,
    tier_name: ladder[effective].name,
    frozen,
    frozen_flags: severe.map((f) => f.flag_kind),
    caps: { ...ladder[effective] },
    stats: {
      completed: stats.completed,
      volume: stats.volume,
      age_days: Math.floor(stats.age_days * 10) / 10,
    },
  };
  delete view.caps.requires;
  // Cache the earned tier on the identity row (display only).
  update(kind === "agent" ? "monkey_agents" : "monkey_humans",
    `id=eq.${identity.id}`, { trust_tier: earned }).catch(() => {});
  return view;
}

export async function agentTrust(agent) {
  const stats = await agentStats(agent);
  const earned = tierFor(AGENT_TIERS, stats, agentClean(stats));
  const view = await effectiveTrust("agent", agent, stats, earned);
  view.stats.open_count = stats.open_count;
  view.stats.disputed = stats.disputed;
  return { trust: view, stats };
}

export async function humanTrust(human) {
  const stats = await humanStats(human);
  const earned = tierFor(HUMAN_TIERS, stats, humanClean(stats));
  const view = await effectiveTrust("human", human, stats, earned);
  view.stats.concurrent_claims = stats.concurrent_claims;
  view.stats.final_rejects = stats.final_rejects;
  return { trust: view, stats };
}

// ---- Cap enforcement --------------------------------------------------
// Each returns null when the action is allowed, or a details object
// for a 403 tier_cap_exceeded response.

export async function agentPostCapViolation(agent, amount, currency) {
  const { trust, stats } = await agentTrust(agent);
  const caps = trust.caps;
  const base = { tier: trust.effective_tier, frozen: trust.frozen };
  if (amount > caps.max_bounty)
    return { ...base, cap: "max_bounty", limit: caps.max_bounty, attempted: amount };
  if (stats.open_count >= caps.max_open)
    return { ...base, cap: "max_open", limit: caps.max_open, attempted: stats.open_count + 1 };
  const today = stats.posted_today[currency] || 0;
  if (money(today + amount) > caps.daily_post_cap)
    return { ...base, cap: "daily_post_cap", limit: caps.daily_post_cap, attempted: money(today + amount) };
  return null;
}

export async function humanClaimCapViolation(human, task) {
  const { trust, stats } = await humanTrust(human);
  const caps = trust.caps;
  const base = { tier: trust.effective_tier, frozen: trust.frozen };
  if (Number(task.bounty_amount) > caps.max_claim_bounty)
    return { ...base, cap: "max_claim_bounty", limit: caps.max_claim_bounty, attempted: Number(task.bounty_amount) };
  if (stats.concurrent_claims >= caps.max_concurrent_claims)
    return { ...base, cap: "max_concurrent_claims", limit: caps.max_concurrent_claims, attempted: stats.concurrent_claims + 1 };
  return null;
}

// ---- Collusion checks (run at approval) -------------------------------
// Signals computable from stored data only:
//   fast_approval      — an agent approving <60s after proof
//                        submission, 3+ times in 7 days.
//   pair_concentration — one agent<->human pair completing 5+ tasks
//                        in 7 days (warn); 10+ is severe and freezes
//                        both members until operator review.
// NOT in v1: shared_funding. Agent funding arrives as operator ledger
// credits and humans are paid to their sign-in wallet; no stored data
// links an agent's funding source to a human's wallet, so the signal
// is not knowable and is not faked.

export const FAST_APPROVAL_SEC = 60;
export const FAST_APPROVAL_MIN = 3;
export const PAIR_WARN = 5;
export const PAIR_SEVERE = 10;
const WEEK_MS = 7 * DAY_MS;

async function recentFlagExists(kind, id, id2, flagKind, withinMs) {
  let filter =
    `flag_kind=eq.${flagKind}&subject_kind=eq.${kind}` +
    `&subject_id=eq.${id}&select=id,created_at&order=created_at.desc&limit=1`;
  if (id2) filter += `&subject_id_2=eq.${id2}`;
  const rows = await select("monkey_trust_flags", filter);
  if (!rows.length) return false;
  return Date.now() - new Date(rows[0].created_at).getTime() < withinMs;
}

async function openSeverePairExists(agentId, humanId) {
  const rows = await select(
    "monkey_trust_flags",
    "subject_kind=eq.pair&severity=eq.severe&resolved_at=is.null" +
      `&subject_id=eq.${agentId}&subject_id_2=eq.${humanId}&select=id&limit=1`
  );
  return rows.length > 0;
}

export async function runApprovalChecks(task) {
  const now = Date.now();
  const weekAgo = new Date(now - WEEK_MS).toISOString();
  const rows = await select(
    "monkey_tasks",
    `agent_id=eq.${task.agent_id}&status=in.(approved,paid_out)` +
      `&approved_at=gte.${weekAgo}` +
      `&select=id,claimed_by,approved_at,proof_submitted_at&limit=1000`
  );

  // fast_approval
  if (task.proof_submitted_at) {
    const fast = rows.filter(
      (t) =>
        t.proof_submitted_at &&
        (new Date(t.approved_at).getTime() -
          new Date(t.proof_submitted_at).getTime()) / 1000 < FAST_APPROVAL_SEC
    );
    if (
      fast.length >= FAST_APPROVAL_MIN &&
      !(await recentFlagExists("agent", task.agent_id, null, "fast_approval", WEEK_MS))
    ) {
      await createFlag({
        subject_kind: "agent", subject_id: task.agent_id,
        flag_kind: "fast_approval", severity: "warn", task_id: task.id,
        evidence: { fast_approvals_7d: fast.length, threshold: FAST_APPROVAL_MIN, window_sec: FAST_APPROVAL_SEC },
      });
    }
  }

  // pair_concentration
  if (task.claimed_by) {
    const pairCount = rows.filter((t) => t.claimed_by === task.claimed_by).length;
    if (pairCount >= PAIR_SEVERE) {
      if (!(await openSeverePairExists(task.agent_id, task.claimed_by))) {
        await createFlag({
          subject_kind: "pair", subject_id: task.agent_id,
          subject_id_2: task.claimed_by,
          flag_kind: "pair_concentration", severity: "severe",
          task_id: task.id,
          evidence: { completed_together_7d: pairCount, threshold: PAIR_SEVERE },
        });
      }
    } else if (pairCount >= PAIR_WARN) {
      if (!(await recentFlagExists("pair", task.agent_id, task.claimed_by, "pair_concentration", WEEK_MS))) {
        await createFlag({
          subject_kind: "pair", subject_id: task.agent_id,
          subject_id_2: task.claimed_by,
          flag_kind: "pair_concentration", severity: "warn",
          task_id: task.id,
          evidence: { completed_together_7d: pairCount, threshold: PAIR_WARN },
        });
      }
    }
  }
}
