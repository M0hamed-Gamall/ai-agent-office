// tools.ts - a "tool" is just a normal function the agent is allowed to ask us to run.
// The model cannot run code itself. It writes a line like:   TOOL: word_count | some text
// and our code (agent.ts) spots that line, runs the function, and gives the result back.

export interface Tool {
  name: string;
  description: string; // shown to the model so it knows when to use the tool
  run(input: string): string;
}

export const wordCount: Tool = {
  name: "word_count",
  description: "Counts the words in the given text. Use it to check length limits.",
  run(input) {
    const words = input.trim().split(/\s+/).filter(Boolean).length;
    return `${words} words`;
  },
};

export const currentDate: Tool = {
  name: "current_date",
  description: "Returns today's date. Input is ignored.",
  run() {
    return new Date().toISOString().slice(0, 10);
  },
};
