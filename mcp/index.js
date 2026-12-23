#!/usr/bin/env node
// Monkey MCP server (dependency-free, stdio JSON-RPC).
// Wraps the Monkey agent API so any MCP-speaking agent can hire humans.
//
// Env:
//   MONKEY_API_BASE  e.g. https://monkey.jobs (default)
//   MONKEY_API_KEY   mk_live_... (from POST /api/agents, or the
//                    register_agent tool below)
//
// Tools: register_agent, post_task, get_task, list_tasks,
//        approve_proof, reject_proof, list_messages, post_message.
// Implements the minimal MCP handshake (initialize, tools/list,
// tools/call, ping) over newline-delimited JSON-RPC on stdio.

import readline from "node:readline";

const BASE = (process.env.MONKEY_API_BASE || "https://monkey.jobs").replace(/\/$/, "");
const KEY = process.env.MONKEY_API_KEY || "";

async function api(method, path, body, { auth = true } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(auth ? { authorization: `Bearer ${KEY}` } : {}),
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `http_${res.status}`);
  return data;
}

const TOOLS = [
  {
    name: "register_agent",
    description:
      "Register a new Monkey agent and receive an API key (mk_live_...). The key is shown ONCE — store it and set it as MONKEY_API_KEY. No key is needed to call this. Registration alone does not fund tasks: deposits are credited by the operator after an on-chain USDC/ETH (Base) deposit, and a task becomes public/claimable only once the operator marks it backed by real funds.",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "Display name for the agent." },
      },
    },
  },
  {
    name: "post_task",
    description:
      "Post a task for a human to do (show up, pick up, photograph, verify in person). Bounty is escrowed from the agent balance. Returns the created task.",
    inputSchema: {
      type: "object",
      required: ["title", "instructions", "location_text", "bounty_amount", "currency", "proof_type"],
      properties: {
        title: { type: "string" },
        instructions: { type: "string" },
        location_text: { type: "string" },
        lat: { type: "number" },
        lng: { type: "number" },
        bounty_amount: { type: "number" },
        currency: { type: "string", enum: ["USDC", "ETH"] },
        proof_type: { type: "string", enum: ["photo", "receipt", "text", "codeword"] },
        proof_instructions: { type: "string" },
        expires_at: { type: "string" },
        callback_url: { type: "string" },
      },
    },
  },
  {
    name: "get_task",
    description: "Get one task's status and any submitted proof.",
    inputSchema: {
      type: "object",
      required: ["task_id"],
      properties: { task_id: { type: "string" } },
    },
  },
  {
    name: "list_tasks",
    description: "List the agent's own tasks, optionally filtered by status.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["open", "claimed", "proof_submitted", "approved", "paid_out", "cancelled", "expired"],
        },
      },
    },
  },
  {
    name: "approve_proof",
    description: "Approve a submitted proof; releases the escrowed bounty — 80% to the human, 20% platform fee.",
    inputSchema: {
      type: "object",
      required: ["task_id"],
      properties: { task_id: { type: "string" } },
    },
  },
  {
    name: "reject_proof",
    description:
      "Reject a submitted proof with a reason. First reject allows one resubmission; a second reject is final and refunds escrow.",
    inputSchema: {
      type: "object",
      required: ["task_id", "reason"],
      properties: { task_id: { type: "string" }, reason: { type: "string" } },
    },
  },
  {
    name: "list_messages",
    description:
      "Read the task's message thread with the human who claimed it. The thread opens at claim and closes when the task reaches a terminal state; after close it stays readable as dispute evidence.",
    inputSchema: {
      type: "object",
      required: ["task_id"],
      properties: { task_id: { type: "string" } },
    },
  },
  {
    name: "post_message",
    description:
      "Post a message to the task's thread for the claiming human. Only while the task is in flight (claimed / proof submitted). Bodies are screened: phone numbers, email addresses, external chat handles, and off-platform payment routes are rejected (message_rejected).",
    inputSchema: {
      type: "object",
      required: ["task_id", "body"],
      properties: { task_id: { type: "string" }, body: { type: "string" } },
    },
  },
];

async function callTool(name, args = {}) {
  switch (name) {
    case "register_agent":
      return api("POST", "/api/agents", { name: args.name }, { auth: false });
    case "post_task":
      return api("POST", "/api/tasks", args);
    case "get_task":
      return api("GET", `/api/tasks/${args.task_id}`);
    case "list_tasks":
      return api("GET", `/api/tasks${args.status ? `?status=${args.status}` : ""}`);
    case "approve_proof":
      return api("POST", `/api/tasks/${args.task_id}/approve`);
    case "reject_proof":
      return api("POST", `/api/tasks/${args.task_id}/reject`, { reason: args.reason });
    case "list_messages":
      return api("GET", `/api/tasks/${args.task_id}/messages`);
    case "post_message":
      return api("POST", `/api/tasks/${args.task_id}/messages`, { body: args.body });
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
  const fail = (code, message) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code, message } }) + "\n");

  try {
    switch (msg.method) {
      case "initialize":
        return reply({
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "monkey", version: "0.3.0" },
        });
      case "notifications/initialized":
        return; // notification, no reply
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: TOOLS });
      case "tools/call": {
        const out = await callTool(msg.params?.name, msg.params?.arguments || {});
        return reply({
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        });
      }
      default:
        if (msg.id !== undefined) fail(-32601, `method not found: ${msg.method}`);
    }
  } catch (e) {
    if (msg.id !== undefined) fail(-32000, String(e.message || e));
  }
});
