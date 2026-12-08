// server.ts - a tiny web server with no framework. It does three jobs:
//   1. serves the files in /public (the office picture)
//   2. GET /events  : Server-Sent Events stream of everything happening in the office
//   3. POST /run and POST /approve : start a run, answer the Manager's question
// It only listens on localhost, so nobody else on your network can use your API key.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import type { OfficeEvent } from "./events.js";
import { createProvider } from "./llm.js";
import { runOffice } from "./office.js";

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const NAMES = ["Manager", "Researcher", "Writer", "Reviewer"];

// ---- The current state of the office, kept so a freshly opened browser tab can catch up ----
const state: any = {
  agents: Object.fromEntries(NAMES.map((n) => [n, { state: "idle", task: "", output: "", bubble: "" }])),
  run: { status: "idle", topic: "", result: "", stopReason: "" },
  stats: null,
  log: [] as string[],
};

const clients = new Set<http.ServerResponse>();

function emit(ev: OfficeEvent) {
  if (ev.type === "agent") {
    const { type, name, ...rest } = ev;
    state.agents[name] = { ...state.agents[name], ...rest };
  } else if (ev.type === "run") {
    const { type, ...rest } = ev;
    state.run = { ...state.run, ...rest };
  } else if (ev.type === "stats") {
    state.stats = ev;
  } else if (ev.type === "log") {
    state.log.push(ev.text);
    if (state.log.length > 100) state.log.shift();
    console.log("  " + ev.text);
  }
  for (const c of clients) c.write(`data: ${JSON.stringify(ev)}\n\n`);
}

// ---- Human approval: the office waits here until the browser calls POST /approve ----
let pendingApproval: ((ok: boolean) => void) | null = null;
function askUser(_question: string): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pendingApproval = null; resolve(false); }, 120_000); // no answer in 2 min = stop
    pendingApproval = (ok) => { clearTimeout(timer); pendingApproval = null; resolve(ok); };
  });
}

let running = false;
const llm = createProvider();

function readJson(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 4000) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(body || "{}")); } catch { resolve({}); } });
  });
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  // Basic safety: only accept POSTs from our own page, not from other websites.
  if (req.method === "POST") {
    const origin = req.headers.origin;
    const ok = !origin || origin === `http://localhost:${config.port}` || origin === `http://127.0.0.1:${config.port}`;
    if (!ok) { res.writeHead(403).end("forbidden"); return; }
  }

  if (req.method === "GET" && url.pathname === "/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(`data: ${JSON.stringify({ type: "snapshot", state, provider: llm.name })}\n\n`);
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }

  if (req.method === "POST" && url.pathname === "/run") {
    if (running) { res.writeHead(409).end(JSON.stringify({ error: "A run is already in progress." })); return; }
    const body = await readJson(req);
    const topic = String(body.topic ?? "").trim().slice(0, 200) || "How do multi-agent AI systems work?";
    running = true;
    for (const n of NAMES) emit({ type: "agent", name: n, state: "idle", task: "", output: "", bubble: "" });
    emit({ type: "run", status: "running", topic, result: "", stopReason: "" });
    runOffice(topic, llm, emit, askUser).finally(() => { running = false; });
    res.writeHead(200).end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/approve") {
    const body = await readJson(req);
    if (pendingApproval) pendingApproval(body.approve === true);
    res.writeHead(200).end(JSON.stringify({ ok: true }));
    return;
  }

  // Static files from /public
  if (req.method === "GET") {
    const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const file = path.resolve(publicDir, rel);
    if (file.startsWith(publicDir + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      // no-store: while you are editing office.js you never want a stale copy in the browser
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(file).pipe(res);
      return;
    }
  }
  res.writeHead(404).end("not found");
});

server.listen(config.port, "127.0.0.1", () => {
  console.log(`\n  AI Office is open at  http://localhost:${config.port}`);
  console.log(`  Provider: ${llm.name}`);
  console.log(`  Limits: ${config.maxRounds} rounds, ${config.maxLlmCalls} calls, ${config.maxTotalTokens} tokens, ${config.maxOutputTokens} tokens per reply\n`);
});
