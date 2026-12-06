// Fills the README deployment and proof tables from deployments.json. MIT (c) 2026 Nivesh Gajengi
import fs from "node:fs";
const d = JSON.parse(fs.readFileSync(new URL("../deployments.json", import.meta.url)));
const X = "https://sepolia.etherscan.io";
const a = (x) => `[${x}](${X}/address/${x})`;
const t = (h) => `[${h.slice(0, 6)}…${h.slice(-4)}](${X}/tx/${h})`;
const dep = [
  "| Contract | Address |", "|---|---|",
  `| ResenHook (Uniswap v4 hook, flags \`BEFORE_SWAP \\| AFTER_SWAP\`) | ${a(d.hook)} |`,
  `| ResenRouter (v4 router; turns a MandateBreach into ROGUE settlement) | ${a(d.router)} |`,
  `| LeashMarket (alpha's SAFE/ROGUE market + operator bond) | ${a(d.market)} |`,
  `| SAFE / ROGUE outcome tokens | ${a(d.safe)} / ${a(d.rogue)} |`,
  `| Uniswap v4 PoolManager (official) | ${a("0xE03A1074c86CFeDd5C142C4F04F1a1536e203543")} |`,
  `| ResenResolver (records of resendesk.eth and its agents) | ${a(d.ens.resolver)} |`,
  `| Agent subname registry (ENSv2 \`UserRegistry\` proxy) | ${a(d.ens.subregistry)} |`,
  `| aUSD / aETH test tokens (open mint, no value) | ${a(d.tokenA)} / ${a(d.tokenB)} |`,
  "", `\`resendesk.eth\` registered: ${t(d.ens.registerTx)} · alpha leashed: ${t(d.leashTx)} · operator bond posted: ${t(d.bondTx)}`,
].join("\n");
const moments = d.proof?.moments || [];
const proof = moments.length
  ? ["| # | What | Tx |", "|---|---|---|", ...moments.map((m, i) => `| ${i + 1} | **${m.kind}** · ${m.label} | ${t(m.tx)} |`)].join("\n")
  : "_Live run pending._";
let r = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
r = r.replace(/<!-- DEPLOY -->[\s\S]*?<!-- \/DEPLOY -->|DEPLOY_TABLE/, `<!-- DEPLOY -->\n${dep}\n<!-- /DEPLOY -->`);
r = r.replace(/<!-- PROOF -->[\s\S]*?<!-- \/PROOF -->|PROOF_TABLE/, `<!-- PROOF -->\n${proof}\n<!-- /PROOF -->`);
fs.writeFileSync(new URL("../README.md", import.meta.url), r);
console.log("README tables:", moments.length, "proof moments");
