// office.js - draws the office on a <canvas> and animates it from the server's event stream.
// No libraries, no image files: every pixel is drawn with plain canvas calls.
//
// The whole idea in one sentence: the server sends small JSON events, we store them on a
// little object per character, and every animation frame we draw each character based on
// that character's current "state". Change the state, and the animation follows.
//
// Read in this order:  1. EVENTS FROM THE SERVER   2. STATE -> ANIMATION   3. DRAWING

const W = 900, H = 560;
const canvas = document.getElementById("office");
const ctx = canvas.getContext("2d");
const dpr = window.devicePixelRatio || 1;
canvas.width = W * dpr; canvas.height = H * dpr;
ctx.scale(dpr, dpr);

// ---- Art settings. Everything you might want to change is here. ----
// color = shirt colour, badge = the little icon drawn on the shirt, desk = where that desk stands.
const ROLES = {
  Manager:    { color: "#4f8cff", badge: "clipboard", desk: { x: 225, y: 205 } },
  Researcher: { color: "#b05cf0", badge: "magnifier", desk: { x: 675, y: 205 } },
  Writer:     { color: "#3fb872", badge: "pencil", desk: { x: 225, y: 445 } },
  Reviewer:   { color: "#f0a030", badge: "check", desk: { x: 675, y: 445 } },
};
const DESK_W = 150, DESK_H = 56, WALL = 105, SPEED = 70;

// ---- One plain object per character: where it is, what it is doing ----
const agents = {};
for (const [name, r] of Object.entries(ROLES)) {
  agents[name] = {
    name, color: r.color, badge: r.badge, desk: r.desk,
    x: r.desk.x, y: r.desk.y - 12,         // everyone starts at their own desk
    state: "idle",          // idle | working | waiting_approval  (sent by the server)
    task: "", output: "", bubble: "", bubbleAt: 0,
    wanderTo: null, waitUntil: 0, moving: false, seated: false, phase: Math.random() * 6,
  };
}
const papers = [];       // little sheets that fly between desks on a handoff
let selected = null;     // which character the side panel is showing
let lastBubble = null;   // the most recent bubble, so only one idle agent chats at a time

// ============ 1. EVENTS FROM THE SERVER ============
// The server streams JSON lines like {type:"agent", name:"Writer", state:"working", ...}
const $ = (id) => document.getElementById(id);

function applyAgent(name, patch) {
  const a = agents[name];
  if (!a) return;
  if (patch.state !== undefined) a.state = patch.state;
  if (patch.task !== undefined) a.task = patch.task;
  if (patch.output !== undefined) a.output = patch.output;
  if (patch.bubble !== undefined) {
    a.bubble = patch.bubble;
    a.bubbleAt = performance.now();
    lastBubble = a.name;
  }
  refreshPanel();
}

function applyRun(run) {
  $("run").disabled = run.status === "running";
  $("result").textContent =
    run.status === "finished" ? (run.result || "(no draft)") + "\n\nStopped because: " + run.stopReason
    : run.status === "running" ? "(working...)" : "(nothing yet)";
}

function applyStats(s) {
  if (s) $("stats").textContent = `calls ${s.calls}/${s.maxCalls} · tokens ${s.tokens}/${s.maxTokens}`;
}

function addLog(text) {
  const el = $("log");
  el.textContent += text + "\n";
  el.scrollTop = el.scrollHeight;
}

const stream = new EventSource("/events");
stream.onmessage = (m) => {
  const ev = JSON.parse(m.data);
  if (ev.type === "snapshot") {          // sent once when the page opens, so a refresh catches up
    for (const [n, p] of Object.entries(ev.state.agents)) applyAgent(n, p);
    applyRun(ev.state.run);
    applyStats(ev.state.stats);
    $("log").textContent = ev.state.log.join("\n") + "\n";
    document.title = "AI Office - " + ev.provider;
  } else if (ev.type === "agent") {
    applyAgent(ev.name, ev);
  } else if (ev.type === "handoff") {
    papers.push({ from: ev.from, to: ev.to, t0: performance.now() });
  } else if (ev.type === "log") {
    addLog(ev.text);
  } else if (ev.type === "stats") {
    applyStats(ev);
  } else if (ev.type === "run") {
    if (ev.status === "running") $("log").textContent = "";
    applyRun(ev);
  }
};
stream.onerror = () => addLog("(lost connection to the server, is it still running?)");

// ============ 2. BUTTONS AND THE SIDE PANEL ============
async function post(path, body) {
  const res = await fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    alert(j.error || "Request failed");
  }
}
$("run").onclick = () => post("/run", { topic: $("topic").value });
$("yes").onclick = () => post("/approve", { approve: true });
$("no").onclick = () => post("/approve", { approve: false });

function refreshPanel() {
  const waiting = Object.values(agents).find((a) => a.state === "waiting_approval");
  $("banner").classList.toggle("show", !!waiting);
  if (waiting) $("bannerText").textContent = `${waiting.name} needs your approval (the plan is in the side panel)`;

  const a = (selected && agents[selected]) || waiting;
  if (!a) return;
  $("pName").textContent = a.name;
  $("pName").style.color = a.color;
  $("pState").textContent = "State: " + a.state.replace("_", " ");
  $("pTask").textContent = a.task || "-";
  $("pOutput").textContent = a.output || "-";
}

canvas.addEventListener("click", (e) => {
  const r = canvas.getBoundingClientRect();
  const mx = (e.clientX - r.left) * (W / r.width);
  const my = (e.clientY - r.top) * (H / r.height);
  let best = null, bestD = 42;
  for (const a of Object.values(agents)) {
    const d = Math.hypot(a.x - mx, a.y - 30 - my);
    if (d < bestD) { best = a.name; bestD = d; }
  }
  selected = best;
  refreshPanel();
});

// ============ 3. STATE -> ANIMATION ============
// idle              -> wander around the open floor
// working           -> walk to its own desk, sit down, type
// waiting_approval  -> sit at its desk and raise a hand
const seatOf = (a) => ({ x: a.desk.x, y: a.desk.y - 12 }); // sit: the desk hides the legs, torso above it

function blocked(a, x, y) { // keep idle spots off the wall, off the floor edge and off other desks
  if (y < WALL + 45 || y > H - 20) return true;
  return Object.entries(ROLES).some(([name, r]) => name !== a.name &&
    Math.abs(x - r.desk.x) < DESK_W / 2 + 25 && Math.abs(y - r.desk.y) < DESK_H / 2 + 45);
}

// Idle agents stretch their legs in a small patch of floor right in front of their OWN desk.
// That keeps them visually attached to their desk and stops them wandering over anyone else's.
function pickWanderTarget(a) {
  for (let i = 0; i < 30; i++) {
    const x = a.desk.x + (Math.random() - 0.5) * 84;    // within ~42 px of the desk centre
    const y = a.desk.y + 82 + Math.random() * 14;       // standing on the floor just in front of it
    if (!blocked(a, x, y)) return { x, y };
  }
  return { x: a.desk.x, y: a.desk.y + 88 };
}

function update(a, dt, now) {
  const target = a.state === "idle"
    ? (a.wanderTo || (now > a.waitUntil ? (a.wanderTo = pickWanderTarget(a)) : null))
    : seatOf(a);
  if (a.state !== "idle") a.wanderTo = null;

  a.moving = false;
  if (target) {
    const dx = target.x - a.x, dy = target.y - a.y, d = Math.hypot(dx, dy);
    if (d > 2) {
      const step = Math.min(d, SPEED * dt);
      a.x += (dx / d) * step;
      a.y += (dy / d) * step;
      a.moving = true;
      a.phase += dt * 10;
    } else if (a.state === "idle") {
      a.wanderTo = null;
      a.waitUntil = now + 4000 + Math.random() * 4000;  // stand still a while before shuffling again
    }
  }
  a.seated = a.state !== "idle" && !a.moving;
  if (a.seated) a.phase += dt * 14;
}

// Keep characters from standing on top of each other (simple push-apart).
function separate() {
  const list = Object.values(agents);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 0.01;
      const min = 34;
      if (d < min) {
        const push = (min - d) / 2;
        const ux = dx / d, uy = dy / d;
        if (!a.seated) { a.x -= ux * push; a.y -= uy * push; }
        if (!b.seated) { b.x += ux * push; b.y += uy * push; }
      }
    }
  }
}

// ============ 4. DRAWING ============
function drawRoom(t) {
  ctx.fillStyle = "#3b4258"; ctx.fillRect(0, 0, W, WALL);                 // wall
  ctx.fillStyle = "#2f3548"; ctx.fillRect(0, WALL - 8, W, 8);             // skirting board

  for (const x of [80, 250, 620, 790]) {                                   // windows
    ctx.fillStyle = "#8fc7f0"; ctx.fillRect(x, 22, 80, 55);
    ctx.fillStyle = "#cfe9fb"; ctx.fillRect(x + 4, 26, 34, 47);
    ctx.fillStyle = "#3b4258"; ctx.fillRect(x + 39, 22, 3, 55);
  }
  ctx.font = "bold 15px system-ui"; ctx.fillStyle = "#dfe4ee"; ctx.textAlign = "center";
  ctx.fillText("AI  OFFICE", W / 2, 58);

  for (let y = WALL; y < H; y += 40) {                                     // floor tiles
    for (let x = 0; x < W; x += 40) {
      ctx.fillStyle = ((x + y) / 40) % 2 ? "#5b6275" : "#555c6e";
      ctx.fillRect(x, y, 40, 40);
    }
  }
  drawPlant(42, WALL + 34);
  drawPlant(W - 42, H - 26);
}

function drawPlant(x, y) {   // a plant, drawn instead of an emoji so it looks the same everywhere
  ctx.fillStyle = "#8a5a3b"; ctx.beginPath();
  ctx.moveTo(x - 10, y); ctx.lineTo(x + 10, y); ctx.lineTo(x + 7, y + 14); ctx.lineTo(x - 7, y + 14);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#3f9d5a";
  for (const [dx, dy, r] of [[-7, -8, 7], [7, -8, 7], [0, -16, 8]]) {
    ctx.beginPath(); ctx.arc(x + dx, y + dy, r, 0, 7); ctx.fill();
  }
}

function drawDesk(a, t) {
  const { x, y } = a.desk, w = DESK_W, h = DESK_H;
  ctx.fillStyle = "rgba(0,0,0,0.22)"; ctx.fillRect(x - w / 2 + 6, y - h / 2 + 8, w, h); // shadow
  ctx.fillStyle = "#a9794a"; ctx.fillRect(x - w / 2, y - h / 2, w, h);                  // top
  ctx.fillStyle = "#c08a58"; ctx.fillRect(x - w / 2, y - h / 2, w, 8);                  // front edge

  const active = a.state !== "idle";                                                    // the laptop
  ctx.fillStyle = "#20242e"; ctx.fillRect(x - 26, y - 22, 52, 32);
  ctx.fillStyle = active ? (Math.sin(t * 14) > 0 ? "#9be7ff" : "#7fd0f0") : "#39414f";
  ctx.fillRect(x - 22, y - 19, 44, 26);

  // a thin strip in the owner's colour, so you can tell whose desk it is at a glance
  ctx.fillStyle = a.color; ctx.globalAlpha = 0.85;
  ctx.fillRect(x - w / 2 + 6, y + h / 2 - 7, w - 12, 4);
  ctx.globalAlpha = 1;
}

// Tiny role icons, drawn with lines and shapes so they look the same on every computer
// (emoji and fonts differ per system; canvas shapes do not).
function drawBadge(kind, x, y) {
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  if (kind === "clipboard") {                       // Manager: a clipboard with two lines
    ctx.strokeRect(x - 4, y - 7, 8, 10);
    ctx.fillRect(x - 2.5, y - 8.5, 5, 2);
    ctx.beginPath();
    ctx.moveTo(x - 2, y - 3); ctx.lineTo(x + 2, y - 3);
    ctx.moveTo(x - 2, y - 0.5); ctx.lineTo(x + 1, y - 0.5);
    ctx.stroke();
  } else if (kind === "magnifier") {                // Researcher: a magnifying glass
    ctx.beginPath(); ctx.arc(x - 1, y - 2, 3.6, 0, 7); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + 1.8, y + 0.8); ctx.lineTo(x + 4.5, y + 3.8); ctx.stroke();
  } else if (kind === "pencil") {                   // Writer: a pencil
    ctx.beginPath();
    ctx.moveTo(x - 4.5, y + 3.5); ctx.lineTo(x - 3.5, y - 0.5);
    ctx.lineTo(x + 2.5, y - 6); ctx.lineTo(x + 4.5, y - 4);
    ctx.lineTo(x - 1.5, y + 2); ctx.closePath(); ctx.stroke();
  } else {                                          // Reviewer: a check mark
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(x - 4.5, y + 0.5); ctx.lineTo(x - 1, y + 4); ctx.lineTo(x + 4.5, y - 4.5);
    ctx.stroke();
  }
  ctx.restore();
}

function drawChar(a, t) {
  const { x, y } = a;
  const swing = a.moving ? Math.sin(a.phase) * 5 : 0;

  ctx.fillStyle = "rgba(0,0,0,0.25)";                                                   // shadow
  ctx.beginPath(); ctx.ellipse(x, y, 14, 5, 0, 0, 7); ctx.fill();

  ctx.fillStyle = "#2b2f3a";                                                            // legs
  ctx.fillRect(x - 8 + swing, y - 14, 6, 14);
  ctx.fillRect(x + 2 - swing, y - 14, 6, 14);

  ctx.fillStyle = a.color; ctx.fillRect(x - 11, y - 38, 22, 26);                        // body
  drawBadge(a.badge, x, y - 24);                                                        // role icon on the shirt

  ctx.strokeStyle = a.color; ctx.lineWidth = 5; ctx.lineCap = "round";                   // arms
  const sy = y - 34;
  ctx.beginPath();
  if (a.state === "waiting_approval") {          // one hand up, waving for attention
    ctx.moveTo(x - 11, sy); ctx.lineTo(x - 15, sy + 14);
    ctx.moveTo(x + 11, sy); ctx.lineTo(x + 16 + Math.sin(t * 9) * 5, sy - 22);
  } else if (a.seated) {                         // both hands on the keyboard, typing
    ctx.moveTo(x - 11, sy); ctx.lineTo(x - 8, sy + 16 + Math.sin(a.phase) * 3);
    ctx.moveTo(x + 11, sy); ctx.lineTo(x + 8, sy + 16 + Math.cos(a.phase * 1.3) * 3);
  } else {                                       // walking: arms swing
    ctx.moveTo(x - 11, sy); ctx.lineTo(x - 14, sy + 14 + swing);
    ctx.moveTo(x + 11, sy); ctx.lineTo(x + 14, sy + 14 - swing);
  }
  ctx.stroke();

  ctx.fillStyle = "#f2c9a0"; ctx.beginPath(); ctx.arc(x, y - 48, 10, 0, 7); ctx.fill();  // head
  ctx.fillStyle = "#222"; ctx.fillRect(x - 5, y - 50, 3, 3); ctx.fillRect(x + 2, y - 50, 3, 3);

  ctx.font = "bold 10px system-ui"; ctx.textAlign = "center";                           // name tag
  const tw = ctx.measureText(a.name).width + 10;
  ctx.fillStyle = a.color;
  ctx.beginPath(); ctx.roundRect(x - tw / 2, y - 74, tw, 13, 4); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.fillText(a.name, x, y - 64);

  if (a.state === "waiting_approval") {
    ctx.font = "bold 18px system-ui"; ctx.fillStyle = "#ffb020"; ctx.fillText("!", x + 26, y - 70);
  }
  if (selected === a.name) {
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(x, y, 20, 8, 0, 0, 7); ctx.stroke();
  }
}

function drawBubble(a, now) {
  // Show the bubble while the agent is busy, and for a few seconds after it finishes.
  const busy = a.state !== "idle";
  const recentlyDone = a.state === "idle" && lastBubble === a.name && now - a.bubbleAt < 5000;
  if (!a.bubble || (!busy && !recentlyDone)) return;

  let text = a.bubble.replace(/\s+/g, " ");
  if (text.length > 40) text = text.slice(0, 39) + "…";
  ctx.font = "12px system-ui"; ctx.textAlign = "center";
  const w = ctx.measureText(text).width + 16, h = 22;
  const bx = Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, a.x));
  const by = a.y - 104;

  ctx.fillStyle = "rgba(255,255,255,0.97)";
  ctx.beginPath(); ctx.roundRect(bx - w / 2, by - h, w, h, 8); ctx.fill();
  ctx.beginPath(); ctx.moveTo(a.x - 5, by); ctx.lineTo(a.x + 5, by); ctx.lineTo(a.x, by + 7); ctx.fill();
  ctx.fillStyle = "#1b1f28"; ctx.fillText(text, bx, by - 7);
}

function drawPapers(now) {
  for (let i = papers.length - 1; i >= 0; i--) {
    const p = papers[i], k = (now - p.t0) / 1000;
    if (k >= 1) { papers.splice(i, 1); continue; }
    const from = agents[p.from].desk, to = agents[p.to].desk;
    const x = from.x + (to.x - from.x) * k;
    const y = from.y + (to.y - from.y) * k - Math.sin(k * Math.PI) * 45;
    ctx.fillStyle = "#fff"; ctx.fillRect(x - 8, y - 10, 16, 20);
    ctx.fillStyle = "#9aa0b0";
    for (let l = 0; l < 3; l++) ctx.fillRect(x - 5, y - 6 + l * 5, 10, 2);
  }
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const t = now / 1000;
  const list = Object.values(agents);

  list.forEach((a) => update(a, dt, now));
  separate();

  drawRoom(t);
  list.filter((a) => a.seated).forEach((a) => drawChar(a, t));   // seated first: the desk covers their legs
  list.forEach((a) => drawDesk(a, t));
  list.filter((a) => !a.seated).sort((p, q) => p.y - q.y).forEach((a) => drawChar(a, t));
  drawPapers(now);
  list.forEach((a) => drawBubble(a, now));

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
