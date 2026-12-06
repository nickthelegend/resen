// Copies the ABIs the app needs from forge output into lib/abis.json (bundled by the web API).
import fs from "node:fs";
const out = {};
for (const n of ["ResenHook", "ResenRouter", "ResenResolver", "LeashMarket", "OutcomeToken", "MandateToken"]) out[n] = JSON.parse(fs.readFileSync(new URL(`../contracts/out/${n}.sol/${n}.json`, import.meta.url))).abi;
fs.writeFileSync(new URL("../lib/abis.json", import.meta.url), JSON.stringify(out));
console.log("lib/abis.json", Object.keys(out).join(", "));
