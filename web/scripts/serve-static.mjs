// Tiny static file server for the exported app (out/) – used by Playwright and for local previews.
//   node scripts/serve-static.mjs [port] [dir]
//   BASE_PATH=/desktop-tutorial node scripts/serve-static.mjs …   serves the export under a sub-path, like a GitHub Pages project site
//   E2E_HOOKS=1 node scripts/serve-static.mjs …   for the e2e tests only (see `hook` below)
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { extname, join, normalize, resolve } from "node:path";

const port = Number(process.argv[2] ?? process.env.PORT ?? 3100);
const root = resolve(process.argv[3] ?? "out");
const base = (process.env.BASE_PATH ?? "").replace(/\/+$/, "");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".gz": "application/gzip",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
};
// what a real static host compresses
const COMPRESS = new Set([".html", ".js", ".css", ".json", ".webmanifest", ".svg", ".txt", ".wasm", ".bin"]);
const gz = new Map();
const hooks = process.env.E2E_HOOKS === "1";

/**
 * e2e only: what a test asks of this server for its own browser, in the cookie tessera-e2e-<name> (a cookie belongs to
 * one browser context, so tests running in parallel are not affected). Playwright cannot do these itself where a service
 * worker makes the request: its own update check in any browser, and every request of it on WebKit (e2e/network.ts).
 *   sw=<name>    a "newer deploy" of sw.js, its VERSION and BUILD ending in -<name>: the browser finds and installs a
 *                really different worker
 *   net=off      no network: every connection is cut; net=noindex: those for the index files of the solutions only;
 *                net=nostatic: those for the app's scripts and styles only
 *   flop=small   the first flop of srp-btn-bb is the small one of the solver's tests (3 turn cards), in the packed form
 *   worker=<id>  the connection for the script a Web Worker starts from is cut, once per <id>
 */
const hook = (req, name) => (hooks ? (new RegExp(`(?:^|;\\s*)tessera-e2e-${name}=([A-Za-z0-9]+)`).exec(String(req.headers.cookie ?? ""))?.[1] ?? "") : "");
const SMALL_FLOP = "src/lib/__tests__/fixtures/tspk-e2e.bin";
const cutWorkers = new Set();

createServer((req, res) => {
  // e2e: a new connection per request. WebKit's network process on Linux dies (cookies and caches gone) when a kept
  // connection is cut: about once in 40 pages opened with net=off, never in 2,000 with this (2026-12-24)
  if (hooks) res.setHeader("connection", "close");
  const url = new URL(req.url ?? "/", "http://x");
  let pathname = decodeURIComponent(url.pathname);
  if (base) {
    // like a project site: <base> without the slash redirects, anything outside <base> is not ours
    if (pathname === base) {
      res.writeHead(301, { location: `${base}/${url.search}` });
      res.end();
      return;
    }
    if (!pathname.startsWith(`${base}/`)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    pathname = pathname.slice(base.length);
  }
  let p = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  const net = hook(req, "net");
  // WebKit checks for a newer sw.js by itself about a second after a page was opened, and that request (the only one with
  // an Origin) comes without cookies: whose browser asks is not known, so it gets no answer and the worker stays as it is
  const unknown = hooks && p === "/sw.js" && req.headers.origin !== undefined;
  if (unknown || net === "off" || (net === "noindex" && /^\/(solutions|postflop)\/index\.json$/.test(p)) || (net === "nostatic" && p.startsWith("/_next/static/"))) {
    req.socket.destroy();
    return;
  }
  const workerScript = hooks && /\/turbopack-worker[^/]*\.js$/.test(p);
  const cut = workerScript && hook(req, "worker");
  if (cut && !cutWorkers.has(cut)) {
    cutWorkers.add(cut);
    req.socket.destroy();
    return;
  }
  if (p === "/postflop/srp-btn-bb/0.bin.gz" && hook(req, "flop") === "small") {
    res.writeHead(200, { "content-type": TYPES[".gz"] });
    res.end(gzipSync(readFileSync(SMALL_FLOP)));
    return;
  }
  let file = join(root, p);
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file) && existsSync(file + ".html")) file += ".html";
  if (!existsSync(file)) {
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
    res.end(existsSync(join(root, "404.html")) ? readFileSync(join(root, "404.html")) : "not found");
    return;
  }
  const headers = { "content-type": TYPES[extname(file)] ?? "application/octet-stream" };
  if (file.endsWith("sw.js")) headers["cache-control"] = "no-cache";
  // every kind of worker starts from this one file: a browser that has it would not ask again, and nothing could be cut
  else if (workerScript) headers["cache-control"] = "no-store";
  else if (p.startsWith("/_next/static/")) headers["cache-control"] = "public, max-age=31536000, immutable";
  let body = readFileSync(file);
  const variant = file.endsWith("sw.js") ? hook(req, "sw") : "";
  if (variant) body = Buffer.from(String(body).replace(/const (VERSION|BUILD) = "([^"]*)";/g, (_, name, value) => `const ${name} = "${value}-${variant}";`));
  if (COMPRESS.has(extname(file)) && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
    // cache per file *and* modification time: the export is rebuilt while this server may keep running
    const key = `${file}:${statSync(file).mtimeMs}:${variant}`;
    let z = gz.get(key);
    if (!z) gz.set(key, (z = gzipSync(body)));
    body = z;
    headers["content-encoding"] = "gzip";
    headers.vary = "Accept-Encoding";
  }
  res.writeHead(200, headers);
  res.end(body);
}).listen(port, () => console.log(`serving ${root} on http://localhost:${port}`));
