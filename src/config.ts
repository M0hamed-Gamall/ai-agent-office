// config.ts - reads settings from the .env file (or the environment) in one place.
import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number, got "${raw}"`);
  }
  return value;
}

export const config = {
  provider: (process.env.LLM_PROVIDER ?? "gemini").trim().toLowerCase(),
  geminiKey: (process.env.GEMINI_API_KEY ?? "").trim(),
  geminiModel: (process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite").trim(),
  openaiKey: (process.env.OPENAI_API_KEY ?? "").trim(),
  openaiModel: (process.env.OPENAI_MODEL ?? "gpt-4o-mini").trim(),

  // Safety limits (the "stop conditions")
  maxRounds: num("MAX_ROUNDS", 3), //        Writer/Reviewer rounds before the Manager gives up
  maxOutputTokens: num("MAX_OUTPUT_TOKENS", 400), // cap on each single reply
  maxLlmCalls: num("MAX_LLM_CALLS", 12), //   hard cap on total model calls per run
  maxTotalTokens: num("MAX_TOTAL_TOKENS", 20000), // hard cap on total tokens per run
  delayMs: num("DELAY_MS", 1200), //         pause between steps, just for watching
  port: num("PORT", 3000),
  autoApprove: (process.env.AUTO_APPROVE ?? "false").trim().toLowerCase() === "true",
};
