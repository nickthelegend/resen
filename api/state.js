// GET /api/state: the live desk: hard mandate, pool price, alpha's leash market, the public plan feed, trades.
import { deskState } from "../scripts/desk.mjs";

export default async function handler(req, res) {
  try {
    const s = await deskState();
    res.setHeader("cache-control", "s-maxage=3, stale-while-revalidate=10");
    res.status(200).json(s);
  } catch (e) {
    res.status(502).json({ error: `Sepolia read failed: ${e.shortMessage || e.message}` });
  }
}
