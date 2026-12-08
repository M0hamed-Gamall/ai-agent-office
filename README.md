# AI Agent Office

A tiny virtual office that runs in your browser. Four AI agents (Manager, Researcher, Writer,
Reviewer) sit at their desks, type when they are working, walk around when they are idle, raise a
hand when they need your approval, and pass work to each other until the Reviewer is happy.

Everything you see is real: a small Node + TypeScript server runs a multi-agent loop, calls a
language model, and streams every state change to the page with Server-Sent Events. The office is
drawn with plain `<canvas>` calls, no game engine, no images, no build step for the front end.

## Run it in three steps

```bash
# 1. install
npm install

# 2. make your settings file, then paste your key into it
cp .env.example .env        # Windows: copy .env.example .env
# open .env and set GEMINI_API_KEY=...   (how to get the key: see "The model and the free tier")

# 3. run
npm run dev
```

Then open **http://localhost:3000**, type a topic, and press **Start work**.

No key yet? Run the fake mode first and watch the whole loop with canned answers:

```bash
npm run demo
```

The page shows the office on the left and, on the right, the full task and last output of whichever
character you click, the final result, and a log of every handoff.

## What you are looking at

| On screen | What it means |
| --- | --- |
| A character walking around | `idle`: that agent has nothing to do |
| Sitting at its desk, screen lit, hands moving | `working`: it is waiting on the model |
| One arm up with a `!` | `waiting_approval`: it needs your click (the yellow banner) |
| Name tag above each head | who that character is; it moves with them, so they stay identifiable when walking |
| Speech bubble | the first line of its current task or its verdict |
| Little paper flying between desks | a handoff: work moving from one agent to the next |
| Counters in the header | model calls and tokens used, against the hard limits |

## How this works

### 1. An agent is a role, a memory and a model

`src/agent.ts` is the whole idea in about 80 lines. An `Agent` holds:

- a **role**: a system prompt ("You are a strict reviewer..."), which is the only thing that makes
  the four agents different from each other;
- a **memory**: an array of chat messages it keeps between calls, trimmed to the last 8 so prompts
  stay small and cheap;
- a **model**: any object with `complete(system, messages, maxTokens)`.

When you call `agent.handle(task, from)`, it adds the task to its memory, asks the model, and
returns the text. It also emits events so the browser can draw what is happening.

### 2. A tool is just a function

The model cannot run code. In `src/tools.ts` a tool is a plain function with a name and a
description. The Reviewer is told it may reply with exactly one line:

```
TOOL: word_count | the draft goes here
```

`agent.ts` spots that line, runs `wordCount(...)`, feeds the result back as a user message and asks
once more. That is the entire "tool use" mechanism: a text convention plus one `if`. Real frameworks
use a JSON schema and the provider's native function calling; this version is the smallest thing that
teaches the same idea.

### 3. The loop lives in plain code, not in the model

`src/office.ts` is the orchestrator, and it is deliberately boring:

1. Manager writes a 3-step plan.
2. Manager raises a hand and waits for **you** to approve the plan (human in the loop).
3. Researcher produces 4 bullet points.
4. Writer drafts a paragraph. Reviewer checks it and answers `VERDICT: APPROVED` or
   `VERDICT: REVISE` plus feedback.
5. If not approved, the Manager loops back to the Writer with the feedback, up to `MAX_ROUNDS`.
6. Manager announces the result.

No agent decides who runs next. The order is a `for` loop in TypeScript, which means you can read it
and change it. That is the single most useful thing to understand about multi-agent systems: the
"intelligence" is in the prompts, the "system" is in your code.

### 4. The state stream

The server never sends the model's raw tokens to the browser. It sends small JSON events
(`src/events.ts`) over Server-Sent Events:

```ts
{ type: "agent",   name: "Writer", state: "working", task: "From Manager: ...", bubble: "..." }
{ type: "handoff", from: "Writer", to: "Reviewer", what: "draft" }
{ type: "stats",   calls: 5, tokens: 812, maxCalls: 12, maxTokens: 20000 }
{ type: "run",     status: "finished", result: "...", stopReason: "Reviewer approved in round 2" }
```

The server keeps the latest copy of that state in memory, so a browser tab that opens late (or
refreshes) gets a `snapshot` event and catches up instantly. `GET /events` is the stream,
`POST /run` starts a run, `POST /approve` answers the Manager's question. That is the whole API.

### 5. State maps to animation, frame by frame

`public/office.js` runs a `requestAnimationFrame` loop. Every frame it does three things:

```js
list.forEach((a) => update(a, dt, now));   // 1. move: walk to your desk, or wander if idle
separate();                                // 2. don't stand inside each other
drawRoom(); drawDesk(...); drawChar(...);  // 3. draw: seated agents first, desks on top of them
```

`update()` is the state machine, and it is only four rules:

- `working` or `waiting_approval` -> walk to your own desk, then sit;
- `idle` -> pick a spot near your desk, walk there, wait a couple of seconds, repeat;
- seated -> hands move on the keyboard;
- `waiting_approval` -> one arm up, waving.

Everything else is drawing. Want a fifth agent? Add a desk position and a colour in the `ROLES`
object at the top of `office.js`, and a new `Agent` in `office.ts`. Nothing else needs to change.

### 6. The stop conditions

Cost control is not an afterthought, it is in the type system. `src/budget.ts` is checked before
every single model call:

- `MAX_ROUNDS` (default 3): how many Writer/Reviewer rounds before the Manager gives up;
- `MAX_LLM_CALLS` (default 12): hard cap on model calls per run;
- `MAX_TOTAL_TOKENS` (default 20000): hard cap on tokens per run;
- `MAX_OUTPUT_TOKENS` (default 400): cap on each individual reply;
- a run also stops if you never answer the approval banner (2 minutes).

Hit any of them and the run ends with a clear "Stopped because: ..." line instead of looping.

## The files

```
package.json          scripts: dev / start / demo / typecheck
tsconfig.json         strict TypeScript, no emit (tsx runs the TS directly)
.env.example          copy to .env and fill in your key
src/config.ts         reads .env once, validates the numbers
src/llm.ts            the model layer: Gemini, OpenAI, and a mock that needs no key
src/budget.ts         the call and token guard
src/tools.ts          word_count and current_date, the two tools agents may ask for
src/events.ts         the event types that travel to the browser
src/agent.ts          role + memory + model + tool convention
src/office.ts         the orchestration loop and the approval wait
src/server.ts         static files, SSE stream, /run, /approve
public/index.html     layout, banner, side panel
public/office.js      canvas drawing and animation
```

## The model and the free tier

The default provider is **Google Gemini** because Google AI Studio hands out a free API key and the
Flash-Lite models are free of charge on the free tier.

**Getting the key, step by step**

1. Go to <https://aistudio.google.com/apikey> and sign in with a Google account.
2. Click **Create API key** (if it asks, create or pick a Google Cloud project first; the free tier
   is counted per project, not per key).
3. Copy the key. It starts with `AIza...`.
4. In this project folder, `cp .env.example .env`, open `.env`, and paste it after `GEMINI_API_KEY=`
   with no quotes and no spaces.
5. `npm run dev`, open <http://localhost:3000>, type a topic, press **Start work**.

**Free tier terms, as checked on 8 December 2026**

Source: <https://ai.google.dev/gemini-api/docs/pricing> and
<https://ai.google.dev/gemini-api/docs/rate-limits>.

- Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`) is listed with **Free Tier: input "Free of
  charge", output "Free of charge"**. Paid tier is $0.30 per 1M input tokens and $2.50 per 1M output
  tokens.
- Free tier usage **is used to improve Google's products** ("Used to improve our products: Yes").
  Paid tier is not. Do not put anything private through the free tier.
- Rate limits are measured in requests per minute, tokens per minute and **requests per day**, are
  applied **per project**, and the daily quota resets at midnight Pacific time. Google does not
  print one fixed set of numbers in the docs; your project's actual limits are shown in AI Studio
  ("View your active rate limits in AI Studio" on the rate-limits page). Check them there.
- New accounts start on the Free tier. Linking a billing account moves you to Tier 1 (paid).
- Model IDs move fast. The Gemini 2.5 models are now limited to accounts that already used them and
  the docs point new projects at 3.5 Flash-Lite / 3.8 Flash, which is why this project defaults to
  `gemini-3.5-flash-lite`. If you ever get a 404 "model not found", check
  <https://ai.google.dev/gemini-api/docs/models> and set `GEMINI_MODEL` in `.env` to a current ID.

## What a run costs

One run is about **9 model calls**: manager plan, researcher, then writer + reviewer per round, then
a closing manager line. Each call sends a short system prompt plus the task, and asks for at most
`MAX_OUTPUT_TOKENS` (400) back.

Expect roughly **3,000 to 6,000 tokens per run**, of which most is input. The exact number is printed
at the end of every run and in the header counters while it runs.

Beyond the free tier, at the paid 3.5 Flash-Lite rates ($0.30 in / $2.50 out per 1M tokens), a run of
~3,500 input + ~700 output tokens costs about **$0.003 (a third of a US cent)**, so roughly 300-400
runs per dollar. Turning `MAX_ROUNDS` down to 1, or `MAX_OUTPUT_TOKENS` to 200, makes it cheaper
still. The budget guard stops the run before it can spend more than that.

## Swapping the provider

Everything is behind one interface in `src/llm.ts`, so the rest of the app does not care.

```bash
# .env
LLM_PROVIDER=openai        # gemini | openai | mock
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o-mini
```

| Variable | Default | What it does |
| --- | --- | --- |
| `LLM_PROVIDER` | `gemini` | `gemini`, `openai`, or `mock` (no key, fake answers) |
| `GEMINI_API_KEY` | - | your AI Studio key |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | any model ID from the Gemini docs |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | - / `gpt-4o-mini` | only used when provider is `openai` |
| `MAX_ROUNDS` | 3 | writer/reviewer rounds before giving up |
| `MAX_OUTPUT_TOKENS` | 400 | cap per reply |
| `MAX_LLM_CALLS` | 12 | cap on model calls per run |
| `MAX_TOTAL_TOKENS` | 20000 | cap on tokens per run |
| `DELAY_MS` | 1200 | pause after each step, so you can watch |
| `PORT` | 3000 | web server port |
| `AUTO_APPROVE` | false | `true` skips the Manager's approval click |

OpenAI is the same three calls, so adding another provider (Groq, Ollama, anything with an HTTP API)
means writing one small class with a `complete()` method.

## Things that trip people up

- **Node 18 or newer.** The code uses the built-in `fetch` and `AbortSignal.timeout`. Check with
  `node -v`. Node 20 or 22 is the smoothest.
- **`GEMINI_API_KEY is empty`** means `.env` is missing or the key line is blank. `.env.example` is a
  template; the app reads `.env`. On Windows, `cp` does not exist: use `copy .env.example .env`.
- **A key pasted with quotes or a trailing space** fails with "API key not valid". Paste the raw
  `AIza...` string.
- **`404 model not found`**: model IDs change. Set `GEMINI_MODEL` to a current one from the docs.
- **`429`**: you hit a free-tier rate limit. The app waits 20s, retries, waits 40s, retries, then
  stops with a readable message. Wait for the daily reset (midnight Pacific) or use `mock` mode.
- **`EADDRINUSE`**: something is already on port 3000. Set `PORT=3001` in `.env`.
- **Nothing happens when you press Start work**: the approval banner waits for a click, and the run
  gives up after 2 minutes. Watch the activity log; it says what each step is doing.
- **`npm run demo` output is fake.** That is the point of the mock provider: watch the machinery for
  free, then add a key for real answers.
- **Never commit `.env`.** It is already in `.gitignore`. If a key leaks, delete it in AI Studio and
  make a new one.
- **A VPN or a corporate network** that blocks `generativelanguage.googleapis.com` will show up as a
  timeout. Try on a normal connection.

## Making it yours

- **New role**: add an `Agent` in `office.ts`, and a colour, badge and desk position in `ROLES` in
  `office.js`. That is the whole change.
- **New tool**: add a function to `tools.ts` and pass it to an agent's constructor.
- **Different loop**: edit `runOffice()` in `office.ts`. Want two researchers in parallel? Call
  `Promise.all([researcherA.handle(...), researcherB.handle(...)])`.
- **Different room**: the whole office is `drawRoom()`, `drawDesk()` and `drawChar()` at the bottom of
  `office.js`. They are ordinary canvas calls.
- **Real token streaming**: swap `POST /run`'s `complete()` for a streaming call and emit a
  `{type:"token"}` event; the page would then type the text out live.

## Notes

- The server binds to `127.0.0.1` only, and `POST` requests from other origins are rejected, so
  nobody else on your network can spend your quota.
- There is no LICENSE file yet. On a public repo that means other people may not legally reuse the
  code; add one if you want them to.
