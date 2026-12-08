// llm.ts - talks to the AI model. One tiny interface, three implementations:
//   gemini (free tier), openai (paid), mock (fake answers, no key, no internet).
// We use plain fetch() instead of an SDK so you can see exactly what goes over the wire.
import { config } from "./config.js";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmProvider {
  name: string;
  complete(system: string, messages: ChatMessage[], maxTokens: number): Promise<LlmResult>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// POST some JSON, retry politely if the free tier says "slow down" (429) or the server is busy (503).
async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) return res.json();

    const errText = await res.text();
    const retryable = res.status === 429 || res.status === 503;
    if (retryable && attempt < 3) {
      const waitSec = 20 * attempt;
      console.log(`   (the API said ${res.status}, rate limit or busy. Waiting ${waitSec}s then retrying...)`);
      await sleep(waitSec * 1000);
      continue;
    }
    throw new Error(explainHttpError(res.status, errText));
  }
  throw new Error("unreachable");
}

function explainHttpError(status: number, body: string): string {
  const short = body.slice(0, 300);
  if (status === 400 && /api key/i.test(body)) return `API key not valid. Check the key in your .env file. (${short})`;
  if (status === 401 || status === 403) return `Key rejected (${status}). Check the key in .env and that it is not restricted. (${short})`;
  if (status === 404) return `Model not found (404). Check GEMINI_MODEL / OPENAI_MODEL in .env. (${short})`;
  if (status === 429) return `Rate limit or free quota used up (429). Wait a minute, or until tomorrow for daily limits. (${short})`;
  return `API error ${status}: ${short}`;
}

// ---------- Gemini (Google AI Studio) ----------
class GeminiProvider implements LlmProvider {
  name = `gemini:${config.geminiModel}`;
  async complete(system: string, messages: ChatMessage[], maxTokens: number): Promise<LlmResult> {
    if (!config.geminiKey) throw new Error("GEMINI_API_KEY is empty. Put your key in the .env file (see README).");
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.geminiModel}:generateContent`;
    const data = await postJson(url, { "x-goog-api-key": config.geminiKey }, {
      systemInstruction: { parts: [{ text: system }] },
      // Gemini calls the assistant role "model"
      contents: messages.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.7 },
    });
    const parts: any[] = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts.map((p) => p.text ?? "").join("").trim();
    if (!text) {
      const why = data.candidates?.[0]?.finishReason ?? data.promptFeedback?.blockReason ?? "unknown";
      throw new Error(`Gemini returned no text (reason: ${why}). Try raising MAX_OUTPUT_TOKENS a little.`);
    }
    const u = data.usageMetadata ?? {};
    return {
      text,
      inputTokens: u.promptTokenCount ?? 0,
      outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
    };
  }
}

// ---------- OpenAI ----------
class OpenAiProvider implements LlmProvider {
  name = `openai:${config.openaiModel}`;
  async complete(system: string, messages: ChatMessage[], maxTokens: number): Promise<LlmResult> {
    if (!config.openaiKey) throw new Error("OPENAI_API_KEY is empty. Put your key in the .env file (see README).");
    const data = await postJson("https://api.openai.com/v1/chat/completions", { Authorization: `Bearer ${config.openaiKey}` }, {
      model: config.openaiModel,
      max_completion_tokens: maxTokens,
      messages: [{ role: "system", content: system }, ...messages],
    });
    const text = (data.choices?.[0]?.message?.content ?? "").trim();
    if (!text) throw new Error("OpenAI returned no text. Try raising MAX_OUTPUT_TOKENS a little.");
    return {
      text,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    };
  }
}

// ---------- Mock (no key needed) ----------
// Gives canned answers so you can watch the whole loop for free. The Reviewer asks for
// one revision first, then approves, so you see the Manager loop.
class MockProvider implements LlmProvider {
  name = "mock (fake answers, no AI called)";
  async complete(system: string, messages: ChatMessage[]): Promise<LlmResult> {
    await sleep(900); // pretend to think, so the animation has time to play
    const last = messages[messages.length - 1]?.content ?? "";
    const turns = messages.filter((m) => m.role === "assistant").length;
    let text: string;
    if (system.includes("ROLE: Manager")) {
      text = last.includes("FINAL")
        ? "Done. The Reviewer approved the draft after one revision. Delivering it to you now."
        : "Plan: 1) Researcher gathers 4 key facts. 2) Writer drafts a short answer. 3) Reviewer checks it. I repeat 2-3 until approved.";
    } else if (system.includes("ROLE: Researcher")) {
      text = "- An agent is a program that calls a language model in a loop.\n- Each agent has a role (its system prompt).\n- Agents pass text to each other: that is a handoff.\n- A loop with a stop condition keeps costs under control.";
    } else if (system.includes("ROLE: Writer")) {
      text = turns === 0
        ? "Agents are programs that use an AI model. Each one has a role."
        : "Multi-agent systems split a job between AI programs. Each agent has a role, such as researcher or writer, and passes its output to the next one, which is called a handoff. A manager repeats the loop until a reviewer approves, and a hard limit stops it from running forever.";
    } else {
      // Reviewer
      if (last.startsWith("TOOL RESULT")) {
        text = turns <= 1
          ? "VERDICT: REVISE\nToo short and vague. Mention handoffs and the stop condition. Aim for 40 to 80 words."
          : "VERDICT: APPROVED\nClear, accurate, right length.";
      } else {
        text = "TOOL: word_count | " + last.slice(last.lastIndexOf("DRAFT:") + 6).trim();
      }
    }
    const inTok = Math.ceil((system.length + messages.reduce((n, m) => n + m.content.length, 0)) / 4);
    return { text, inputTokens: inTok, outputTokens: Math.ceil(text.length / 4) };
  }
}

export function createProvider(): LlmProvider {
  switch (config.provider) {
    case "gemini": return new GeminiProvider();
    case "openai": return new OpenAiProvider();
    case "mock": return new MockProvider();
    default: throw new Error(`Unknown LLM_PROVIDER "${config.provider}". Use gemini, openai or mock.`);
  }
}
