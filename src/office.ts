// office.ts - the Manager's loop. This is the "orchestration": plain code that decides
// who works next, passes the output along, and knows when to stop.
import { Agent } from "./agent.js";
import { Budget, BudgetExceeded } from "./budget.js";
import { config } from "./config.js";
import type { Emit } from "./events.js";
import type { LlmProvider } from "./llm.js";
import { currentDate, wordCount } from "./tools.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Tell the browser a paper moves between desks, then wait so the animation can play.
async function handoff(emit: Emit, from: string, to: string, what: string) {
  emit({ type: "handoff", from, to, what });
  emit({ type: "log", text: `HANDOFF ${from} -> ${to} (${what})` });
  await sleep(Math.max(config.delayMs, 800));
}

export async function runOffice(
  topic: string,
  llm: LlmProvider,
  emit: Emit,
  askUser: (question: string) => Promise<boolean>, // resolves when the user clicks Approve / Reject
) {
  const budget = new Budget();

  // Four agents. Same code, different roles. The role text is the whole "personality".
  const manager = new Agent("Manager",
    "You are the office manager. You break a task into a short numbered plan and announce results.", llm, budget, emit);
  const researcher = new Agent("Researcher",
    "You are a researcher. Give 4 short, factual bullet points on the topic. No introduction.", llm, budget, emit, [currentDate]);
  const writer = new Agent("Writer",
    "You are a writer. Turn the notes into a clear paragraph for a beginner. Output only the paragraph. " +
    "If given reviewer feedback, rewrite the paragraph to fix it.", llm, budget, emit);
  const reviewer = new Agent("Reviewer",
    "You are a strict reviewer. The draft must be 40 to 100 words, accurate, and clear to a beginner. " +
    "First use the word_count tool on the draft. Then reply with exactly: 'VERDICT: APPROVED' or " +
    "'VERDICT: REVISE' on the first line, then one or two sentences of feedback.", llm, budget, emit, [wordCount]);

  let result = "";
  let stopReason = "";

  try {
    // Step 1: Manager makes a plan
    const plan = await manager.handle(`Topic from the boss: "${topic}". Write a 3-step plan for your team.`, "You (the boss)");

    // Step 1b: Manager raises a hand and waits for YOU (human-in-the-loop)
    if (!config.autoApprove) {
      emit({ type: "agent", name: "Manager", state: "waiting_approval", task: `Please approve this plan:\n${plan}`, bubble: "Approve my plan?" });
      emit({ type: "log", text: "Manager is waiting for your approval (click the Manager or the banner)" });
      const ok = await askUser("Approve the Manager's plan?");
      emit({ type: "agent", name: "Manager", state: "idle", bubble: ok ? "Plan approved" : "Plan rejected" });
      if (!ok) {
        stopReason = "you rejected the plan";
        return;
      }
    }

    // Step 2: Researcher gathers facts
    await handoff(emit, "Manager", "Researcher", "plan + topic");
    const facts = await researcher.handle(`Topic: "${topic}". Plan: ${plan}`, "Manager");

    // Step 3: Writer <-> Reviewer loop, controlled by the Manager
    let draft = "";
    let feedback = "";
    let approved = false;
    for (let round = 1; round <= config.maxRounds; round++) {
      emit({ type: "log", text: `Round ${round} of max ${config.maxRounds}` });

      await handoff(emit, round === 1 ? "Researcher" : "Manager", "Writer", round === 1 ? "research notes" : "reviewer feedback");
      const writerTask = round === 1
        ? `Topic: "${topic}"\nResearch notes:\n${facts}\nWrite the paragraph.`
        : `Your last draft was rejected. Reviewer feedback: ${feedback}\nRewrite the paragraph.`;
      draft = await writer.handle(writerTask, round === 1 ? "Researcher (via Manager)" : "Manager");

      await handoff(emit, "Writer", "Reviewer", "draft");
      const verdict = await reviewer.handle(`Review this draft on the topic "${topic}".\nDRAFT: ${draft}`, "Writer (via Manager)");

      if (/VERDICT:\s*APPROVED/i.test(verdict)) {
        approved = true;
        stopReason = `Reviewer approved in round ${round}`;
        break;
      }
      feedback = verdict.replace(/VERDICT:\s*REVISE/i, "").trim();
      await handoff(emit, "Reviewer", "Manager", "needs changes, loop again");
      if (round === config.maxRounds) stopReason = `max rounds (${config.maxRounds}) reached without approval`;
    }
    result = draft;

    // Step 4: Manager announces the result
    await handoff(emit, "Reviewer", "Manager", "final verdict");
    await manager.handle(
      approved
        ? "FINAL: the reviewer approved the draft. Announce delivery in one sentence."
        : "FINAL: we ran out of rounds. Announce in one sentence that you are delivering the best draft anyway.",
      "Reviewer",
    );
  } catch (err) {
    if (err instanceof BudgetExceeded) {
      stopReason = `safety stop: ${err.message}`;
    } else {
      stopReason = "error: " + (err instanceof Error ? err.message : String(err));
    }
    emit({ type: "log", text: "STOPPED: " + stopReason });
  } finally {
    emit({ type: "run", status: "finished", result, stopReason });
    emit({ type: "log", text: `Run over. ${budget.calls} model calls, ${budget.totalTokens} tokens.` });
  }
}
