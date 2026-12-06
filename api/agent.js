// POST /api/agent {who, instruction?, note?}: run one live Claude Haiku turn for alpha (trader) or warden (watchdog).
// Returns every model message and tool call; swaps are real Sepolia transactions.
import { runAgent } from "../scripts/agent.mjs";

export const config = { maxDuration: 120 };
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const { who, instruction, note } = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  if (!["alpha", "warden"].includes(who)) return res.status(400).json({ error: "who must be alpha or warden" });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: "Setup required: ANTHROPIC_API_KEY is not set on this deployment" });
  if (!process.env.AGENT_ALPHA_KEY || !process.env.AGENT_BETA_KEY) return res.status(503).json({ error: "Setup required: agent keys are not set on this deployment" });
  const events = [];
  try {
    await runAgent({ who, instruction: String(instruction || "").slice(0, 600) || undefined, note: note ? String(note).slice(0, 800) : undefined, onEvent: (e) => events.push({ t: Date.now(), ...e }), maxSteps: 6 });
    res.status(200).json({ events });
  } catch (e) {
    res.status(500).json({ events, error: e.message });
  }
}
