// Local dev server: serves public/ and the api/ handlers with a Vercel-like req/res. `node scripts/serve.mjs`
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const PORT = Number(process.env.PORT || 4173);
const root = new URL("../web/dist/", import.meta.url).pathname;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".webp": "image/webp", ".woff2": "font/woff2" };
http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) {
    const mod = await import(new URL(`../api/${path.basename(url.pathname)}.js`, import.meta.url)).catch(() => null);
    if (!mod) { res.writeHead(404).end("{}"); return; }
    let body = ""; for await (const c of req) body += c;
    req.body = body ? JSON.parse(body) : undefined;
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
    return mod.default(req, res);
  }
  let f = path.join(root, url.pathname === "/" ? "index.html" : url.pathname);
  if (!f.startsWith(root)) { res.writeHead(404).end("not found"); return; }
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, "index.html"); // SPA routes
  res.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }).end(fs.readFileSync(f));
}).listen(PORT, () => console.log(`resen desk on http://localhost:${PORT}`));
