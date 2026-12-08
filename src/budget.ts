// budget.ts - the safety net. Every model call goes through here first.
// If we hit a limit, we throw and the office stops. This is what prevents runaway loops.
import { config } from "./config.js";

export class BudgetExceeded extends Error {}

export class Budget {
  calls = 0;
  inputTokens = 0;
  outputTokens = 0;

  get totalTokens() {
    return this.inputTokens + this.outputTokens;
  }

  // Call before every model call.
  checkBeforeCall() {
    if (this.calls >= config.maxLlmCalls) {
      throw new BudgetExceeded(`call limit reached (${config.maxLlmCalls} model calls)`);
    }
    if (this.totalTokens >= config.maxTotalTokens) {
      throw new BudgetExceeded(`token limit reached (${this.totalTokens} of ${config.maxTotalTokens})`);
    }
  }

  // Call after every model call.
  record(inputTokens: number, outputTokens: number) {
    this.calls += 1;
    this.inputTokens += inputTokens;
    this.outputTokens += outputTokens;
  }
}
