// GET /api/ens: resolve the desk and agent names through the ENSv2 Universal Resolver (same path as any ENS app).
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { D, RPC } from "../scripts/desk.mjs";

const UR = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
export default async function handler(req, res) {
  const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
  try {
    const name = D.desk.name;
    const keys = ["maxSize", "maxSlippageBps", "description", "url", "com.resen.hook"];
    const akeys = ["status", "description", "com.resen.role", "com.resen.market"];
    const [resolver, ...texts] = await Promise.all([
      pub.getEnsResolver({ name, universalResolverAddress: UR }),
      ...keys.map((key) => pub.getEnsText({ name, key, universalResolverAddress: UR })),
    ]);
    const agents = await Promise.all(Object.values(D.agents).map(async (a) => {
      const [addr, ...vals] = await Promise.all([
        pub.getEnsAddress({ name: a.name, universalResolverAddress: UR }),
        ...akeys.map((key) => pub.getEnsText({ name: a.name, key, universalResolverAddress: UR }).catch(() => null)),
      ]);
      return { name: a.name, addr, records: Object.fromEntries(akeys.map((k, i) => [k, vals[i]])) };
    }));
    res.setHeader("cache-control", "s-maxage=5, stale-while-revalidate=20");
    res.status(200).json({ via: "ENSv2 Universal Resolver " + UR, name, resolver, records: Object.fromEntries(keys.map((k, i) => [k, texts[i]])), agents });
  } catch (e) {
    res.status(502).json({ error: `ENS resolution failed: ${e.shortMessage || e.message}` });
  }
}
