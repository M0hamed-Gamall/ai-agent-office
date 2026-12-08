// agent.ts - an "agent" is just: a role (system prompt) + a memory (message list) + a model.
// Calling agent.handle(task) adds the task to its memory, asks the model, and returns the reply.
// If the reply is a tool request, we run the tool, feed the result back, and ask once more.
// Along the way it emits events so the browser can show what it is doing.
import { Budget } from "./budget.js";
import { config } from "./config.js";
import type { Emit } from "./events.js";
import type { ChatMessage, LlmProvider } from "./llm.js";
import type { Tool } from "./tools.js";

const MAX_MEMORY_MESSAGES = 8; // keep the last 8 messages so prompts (and costs) stay small
const MAX_TOOL_STEPS = 1; //      at most one tool call per task

const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim() ?? "";

export class Agent {
  private memory: ChatMessage[] = [];

  constructor(
    public readonly name: string,
    private readonly role: string, //  what this agent is and how it behaves
    private readonly llm: LlmProvider,
    private readonly budget: Budget,
    private readonly emit: Emit,
    private readonly tools: Tool[] = [],
  ) {}

  // The system prompt = role + the list of tools it may use + the length rule.
  private systemPrompt(): string {
    let p = `ROLE: ${this.name}\n${this.role}\nBe brief. Never write more than 120 words.`;
    if (this.tools.length > 0) {
      p += "\n\nYou may use a tool. To use one, reply with ONLY one line in this exact form:\n" +
        "TOOL: <tool_name> | <input text>\nAvailable tools:\n" +
        this.tools.map((t) => `- ${t.name}: ${t.description}`).join("\n");
    }
    return p;
  }

  async handle(task: string, from: string): Promise<string> {
    // Tell the browser: this agent now has a task, so sit down and type.
    this.emit({ type: "agent", name: this.name, state: "working", task: `From ${from}:\n${task}`, bubble: firstLine(task) });
    this.emit({ type: "log", text: `${from} -> ${this.name}: ${firstLine(task).slice(0, 80)}` });
    this.memory.push({ role: "user", content: task });

    try {
      for (let step = 0; ; step++) {
        this.budget.checkBeforeCall(); // stop here if we are over budget
        const result = await this.llm.complete(
          this.systemPrompt(),
          this.memory.slice(-MAX_MEMORY_MESSAGES),
          config.maxOutputTokens,
        );
        this.budget.record(result.inputTokens, result.outputTokens);
        this.emit({
          type: "stats", calls: this.budget.calls, tokens: this.budget.totalTokens,
          maxCalls: config.maxLlmCalls, maxTokens: config.maxTotalTokens,
        });
        this.memory.push({ role: "assistant", content: result.text });

        const call = step < MAX_TOOL_STEPS ? this.parseToolCall(result.text) : null;
        if (!call) {
          this.emit({ type: "agent", name: this.name, state: "idle", output: result.text, bubble: "Done: " + firstLine(result.text) });
          this.emit({ type: "log", text: `${this.name} finished (${result.outputTokens} output tokens)` });
          return result.text;
        }
        const output = call.tool.run(call.input);
        this.emit({ type: "log", text: `${this.name} used tool ${call.tool.name} -> ${output}` });
        this.emit({ type: "agent", name: this.name, bubble: `Tool ${call.tool.name}: ${output}` });
        this.memory.push({ role: "user", content: `TOOL RESULT: ${output}` });
      }
    } catch (err) {
      // On any failure, make sure the character stands up again before the error travels on.
      this.emit({ type: "agent", name: this.name, state: "idle", bubble: "Stopped" });
      throw err;
    }
  }

  // Looks for a line like "TOOL: word_count | some text" in the reply.
  private parseToolCall(text: string): { tool: Tool; input: string } | null {
    const match = text.match(/^TOOL:\s*(\w+)\s*\|\s*([\s\S]*)$/);
    if (!match) return null;
    const tool = this.tools.find((t) => t.name === match[1]);
    return tool ? { tool, input: match[2] } : null;
  }
}
