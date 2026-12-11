// Development preview: serves the webview in a normal browser, with the extension host replaced by
// this server (same session code). Usage:
//   npm run build && node scripts/preview-server.mjs [--port 5178] [--shots <dir>]
// then open http://localhost:5178/?path=<absolute path to a file or case>&bg=dark
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { openDataset, ViewerSession, writeStream } = require(join(root, "out", "session.js"));

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const port = Number(opt("--port", 5178));
const shots = resolve(opt("--shots", join(root, ".testdata", "shots")));

const sessions = new Map(); // id -> { session, res, queue }

function encode(value) {
  return JSON.stringify(value, (_k, v) => {
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
      return { __t: v.constructor.name, b64: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64") };
    }
    return v;
  });
}

const page = (query) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>CFD Viewer preview</title>
<link rel="stylesheet" href="/viewer.css">
<style>body{background:#1e1e1e;--vscode-foreground:#cccccc;--vscode-editor-background:#1e1e1e;--vscode-sideBar-background:#252526}</style>
</head><body><div id="app"></div>
<script>
(() => {
  const q = new URLSearchParams(${JSON.stringify(query)});
  const id = Math.random().toString(36).slice(2);
  const pending = [];
  let open = false;
  const send = (m) => fetch('/msg?id=' + id, { method: 'POST', body: JSON.stringify(m) });
  window.acquireVsCodeApi = () => ({ postMessage: (m) => (open ? send(m) : pending.push(m)), getState() {}, setState() {} });
  const types = { Float32Array, Float64Array, Int32Array, Uint32Array, Uint8Array, Int8Array, Int16Array, Uint16Array };
  const decode = (s) => JSON.parse(s, (_k, v) => {
    if (v && v.__t) {
      const bin = atob(v.b64); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new types[v.__t](bytes.buffer);
    }
    return v;
  });
  const es = new EventSource('/events?id=' + id + '&' + q.toString());
  es.onopen = () => { open = true; pending.splice(0).forEach(send); };
  es.onmessage = (e) => window.dispatchEvent(new MessageEvent('message', { data: decode(e.data) }));
})();
</script>
<script src="/webview.js"></script>
</body></html>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    if (url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(page(url.searchParams.toString()));
    } else if (url.pathname === "/webview.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end(readFileSync(join(root, "out", "webview.js")));
    } else if (url.pathname === "/viewer.css") {
      res.writeHead(200, { "Content-Type": "text/css" });
      res.end(readFileSync(join(root, "media", "viewer.css")));
    } else if (url.pathname === "/events") {
      const id = url.searchParams.get("id");
      const path = url.searchParams.get("path");
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      res.write(": open\n\n");
      const entry = { session: null, res, queue: [] };
      sessions.set(id, entry);
      req.on("close", () => sessions.delete(id));
      const post = (m) => res.write(`data: ${encode(m)}\n\n`);
      try {
        const ds = await openDataset(path, { loadCompanionFiles: url.searchParams.get("companions") !== "0" });
        entry.session = new ViewerSession(ds, {
          post,
          settings: () => ({
            background: url.searchParams.get("bg") || "dark",
            colormap: url.searchParams.get("cmap") || "Turbo",
            zoomSpeed: Number(url.searchParams.get("zoom")) || 1,
          }),
          log: (s) => console.log(`[${ds.title}] ${s}`),
          saveImage: async (dataUrl, name) => {
            mkdirSync(shots, { recursive: true });
            const file = join(shots, url.searchParams.get("shot") || name);
            writeFileSync(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));
            console.log(`saved ${file}`);
            return file;
          },
          saveCsv: async (name, fill) => {
            mkdirSync(shots, { recursive: true });
            const file = join(shots, name);
            const rows = await writeStream(file, fill);
            console.log(`saved ${file} (${rows} rows)`);
            return file;
          },
        });
      } catch (e) {
        entry.error = String(e && e.message ? e.message : e);
      }
      for (const m of entry.queue.splice(0)) await handle(entry, m, post);
    } else if (url.pathname === "/msg" && req.method === "POST") {
      const body = await new Promise((ok) => {
        let s = "";
        req.on("data", (c) => (s += c));
        req.on("end", () => ok(s));
      });
      const entry = sessions.get(url.searchParams.get("id"));
      res.writeHead(204).end();
      if (!entry) return;
      const m = JSON.parse(body);
      const post = (x) => entry.res.write(`data: ${encode(x)}\n\n`);
      if (!entry.session && !entry.error) entry.queue.push(m);
      else await handle(entry, m, post);
    } else {
      res.writeHead(404).end();
    }
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500).end(String(e));
  }
});

async function handle(entry, m, post) {
  if (entry.error) {
    if (m.type === "ready") post({ type: "error", message: entry.error, context: "open" });
    return;
  }
  await entry.session.handle(m);
}

server.listen(port, () => console.log(`CFD Viewer preview on http://localhost:${port}/?path=...`));
