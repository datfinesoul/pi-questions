// Adapted from amosblomqvist/pi-config. See README.md, Attribution.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import type { AskUserQuestionMode, AskUserQuestionResultDetails } from "./types.ts";
import { askText, askChoice, type ScopeState } from "./ui.ts";
import { normalizeOptions, getOtherLabel, cancelledResult, unavailableResult, buildResult, withUILock } from "../../src/questions.ts";
import { CONTEXT_FRAME_GUIDELINE, CONFIRMATION_GUIDELINES, installRuleBlock, readConfig, writeConfig } from "../../src/decision-rule.ts";
import { normalizeScope, recordQuestionResult, resolveStoreState } from "../../src/answer-store.ts";
import { registerQuestionHistory, syncQuestionHistoryTool } from "./history.ts";
import { runQuestionsCommand } from "./command.ts";
import { offerDecisionRule, offerAnswerStore } from "../../src/startup-offer.ts";
import { registerQuestionRecovery, extractFramedContext } from "../../src/question-recovery.ts";
import type { DecisionRule } from "../../src/decision-rule.ts";
const STATUS_KEY = "pi-questions";
const RELOAD_STATUS = "Run /reload to load the decision rule";

function reportInvalidBlock(ctx: ExtensionContext, path: string) {
	ctx.ui.notify(
		`pi-questions: ${path} has damaged decision-rule markers. Fix the markers and run /reload.`,
		"warning",
	);
}

async function applyDecisionRule(ctx: ExtensionContext, announceUnchanged: boolean, decision: DecisionRule): Promise<boolean> {
	const result = await installRuleBlock(ctx.cwd);
	if (result.action === "invalid") {
		reportInvalidBlock(ctx, result.path);
		return false;
	}
	await writeConfig(ctx.cwd, { decisionRule: decision });
	if (result.action === "unchanged") {
		if (announceUnchanged) {
			ctx.ui.notify(`The decision rule is already in ${result.path}. No reload is needed.`, "info");
		}
		return true;
	}
	const verb = result.action === "replaced" ? "updated in" : "added to";
	ctx.ui.notify(`Decision rule ${verb} ${result.path}. Run /reload to load it.`, "info");
	// Pi replaces the last chat status line with its own reload message, so keep
	// the hint in the footer until the next session start clears it.
	ctx.ui.setStatus?.(STATUS_KEY, RELOAD_STATUS);
	return true;
}

// Offer each unset decision once per project, then keep the owned block
// current. Fields already set in the config file are never offered again.
// Escape on an offer, or damaged rule markers, defers later offers that
// session but records nothing for the escaped field.
async function reconcileDecisionRule(ctx: ExtensionContext) {
	if (!ctx.hasUI || ctx.mode !== "tui") return;
	if (typeof ctx.isProjectTrusted === "function" && ctx.isProjectTrusted() === false) return;

	// A reached session start means the rule from the last reload is loaded.
	ctx.ui.setStatus?.(STATUS_KEY, undefined);

	const config = await readConfig(ctx.cwd);
	if (config.error) {
		ctx.ui.notify(`pi-questions: ${config.error}. Fix or delete ${config.path}.`, "warning");
	}
	// A structurally invalid file can never record a decision, so offering or
	// installing the rule would repeat every session and change AGENTS.md
	// without a record. Field-value errors in a valid object still offer.
	if (config.structuralError) return;

	const state = config.settings.decisionRule;
	let deferStoreOffer = false;

	if (state === "on" || state === "recover") {
		await applyDecisionRule(ctx, false, state);
	} else if (state !== "off") {

		// The configuration file is the only record of the decision. A rule block that
		// is already in the file means an accept writes nothing, not that the offer is
		// skipped.
		// The choice dialog distinguishes Escape from No. Only an explicit answer
		// is saved.
		const choice = await withUILock(() => offerDecisionRule(ctx));
		if (choice !== "Yes" && choice !== "Yes, with one retry" && choice !== "No") {
			deferStoreOffer = true;
		} else if (choice === "No") {
			await writeConfig(ctx.cwd, { decisionRule: "off" });
		} else if (!await applyDecisionRule(ctx, true, choice === "Yes, with one retry" ? "recover" : "on")) {
			deferStoreOffer = true;
		}
	}

	if (!deferStoreOffer && config.settings.answerStore === undefined) {
		const storeChoice = await withUILock(() => offerAnswerStore(ctx));
		if (storeChoice === "Yes") {
			await writeConfig(ctx.cwd, { answerStore: "on" });
			ctx.ui.notify("Answer store is on for this project. The /questions browser and question_history tool are available now.", "info");
		} else if (storeChoice === "No") {
			await writeConfig(ctx.cwd, { answerStore: "off" });
		}
	}
}

const OptionSchema = Type.Object({
	label: Type.String({
		description:
			'Use a short, plain label, usually 2–6 words. Do not mark, rank, or order options by preference.',
	}),
	value: Type.Optional(
		Type.String({
			description: "Optional machine-readable value returned for the option. Defaults to the label.",
		}),
	),
	description: Type.Optional(Type.String({
		description: "Optional explanation of the main benefit or trade-off. Use one short sentence. Omit it when the label is clear.",
	})),
});

// The framed context message is ordinary assistant chat text before the
// tool call, not a tool argument. Capture it from the nearest assistant
// message on the current branch so the store can show it in previews.
// Older assistant messages never count: their context belongs to old calls.
function captureContextMessage(ctx: any): string | undefined {
	try {
		const branch = typeof ctx.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : undefined;
		if (!Array.isArray(branch)) return undefined;
		for (let i = branch.length - 1; i >= 0; i--) {
			const entry = branch[i];
			if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
			const content = Array.isArray(entry.message.content) ? entry.message.content : [];
			const text = content.filter((block: any) => block?.type === "text").map((block: any) => block.text).join("\n");
			return extractFramedContext(text);
		}
	} catch {
		return undefined;
	}
	return undefined;
}

async function recordResult(ctx: any, params: any, result: any, selectedScope: "project" | "user" = normalizeScope(params.scope), contextMessage?: string) {
	try {
		const state = await resolveStoreState(ctx);
		if (!state.enabled || !state.projectPath || !result?.details) return result;
		const sessionId = typeof ctx.sessionManager?.getSessionId === "function"
			? ctx.sessionManager.getSessionId()
			: ctx.sessionId ?? null;
		await recordQuestionResult({
			root: state.root,
			projectPath: state.projectPath,
			scope: selectedScope,
			details: result.details,
			options: normalizeOptions(params.options),
			sessionId,
			contextMessage,
		});
	} catch (error) {
		ctx.ui?.notify?.(`pi-questions: answer store failed: ${(error as Error).message}`, "warning");
	}
	return result;
}

const AskUserQuestionParams = Type.Object({
	question: Type.String({
		description: "Ask exactly one direct question. Use plain words, aim for 25 words or fewer, and refer to the context message by a named subject.",
	}),
	details: Type.Optional(
		Type.String({
			description: "Optional context the user must see while the dialog is open. Prefer 1–2 short sentences and usually 50 words or fewer. Write longer context in the message before the call. Omit details when the question and choices are clear. Preserve essential risks and conditions, even when they need more words.",
		}),
	),
	options: Type.Optional(
		Type.Array(OptionSchema, {
			description:
				"Optional multiple-choice options. Omit or pass an empty array for free-form text input. Choice lists always include a custom text row: [Feedback] in single-select and [Other] in multi-select. If an option has that label, the row reads [Feedback (custom)] or [Other (custom)].",
		}),
	),
	multiSelect: Type.Optional(
		Type.Boolean({
			description: "Set to true to allow multiple answers to be selected for a question.",
		}),
	),
	scope: Type.Optional(
		Type.String({
			description: 'Record the answer in the "project" store or the "user" store. Default "project". Use "user" only for a lasting preference that applies across projects.',
		}),
	),
});

import { registerConfigurationGuidance } from "../../src/configuration-guidance.ts";

export default function askUserQuestion(pi: ExtensionAPI) {
  registerConfigurationGuidance(pi, import.meta.url);
  registerQuestionRecovery(pi);
  registerQuestionHistory(pi);
  pi.registerCommand("questions", {
    description: "Browse or curate saved question answers, or export a decisions document",
    getArgumentCompletions(prefix: string) {
      const choices = ["status", "raw", "curated", "export", "user"];
      return choices.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value }));
    },
    handler: (args, ctx) => runQuestionsCommand(args, ctx),
  });
	pi.registerTool({
		name: "ask_user_question",
		label: "ask_user_question",
		description:
			"Ask the user one focused question and wait for their answer. Use this when missing information or a user decision materially affects the work. Avoid interrupting for minor choices that have a reasonable default.",
		promptSnippet:
			"Ask one focused question when missing information or an unresolved user decision materially affects the work.",
		promptGuidelines: [
			"Ask exactly one question per tool call.",
			...CONFIRMATION_GUIDELINES,
			"Before the ask_user_question call, write one short message with the context the user needs to decide. State the facts, the trade-off, and any constraint. This message does not replace the tool call.",
			CONTEXT_FRAME_GUIDELINE,
			"Keep the question and choices short, and refer to that message by a named subject. Do not rely only on positions such as 'option 2 above'. The question and choices must still make sense when the message has scrolled away.",
			"Treat an answer as authorization only for the action explicitly asked about. Selecting an approach does not by itself authorize its execution. Cancellation, unavailable UI, and empty text do not imply approval.",
			"If the user replies with a question or asks for clarification, answer it in prose and end the turn. For clarification replies, do not repeat or rephrase the pending decision in that turn, and wait for the user's next message.",
			"If the user cancels a question, do not repeat or rephrase it unless the user requests it.",
			"After clarification or cancellation, you may briefly state that the decision remains open in prose.",
			"Use STE100-inspired wording in questions, details, and choices: plain words, active voice, and one idea per sentence. Avoid jargon, filler, and semicolons.",
			"Keep the question direct, usually 25 words or fewer. Give each choice a short label, usually 2–6 words.",
			"Name the concrete change and its effect on the user. Do not refer to code identifiers, file paths, or a list position such as item 12 without naming the subject.",
			"Use details only for the context the user must see while the dialog is open. Prefer 1–2 short sentences and usually 50 words or fewer. Write longer context in the message before the tool call. Omit details when the question and choices are clear.",
			"Use at most one short sentence for each choice description. State its main benefit or trade-off. Omit descriptions that repeat labels.",
			"Preserve essential risks, conditions, uncertainty, and technical names. Use more words when needed for a safe, informed choice. Never truncate text to meet a length target.",
			"Ask only questions that materially affect the work. Use separate calls for distinct decisions, and avoid unnecessary follow-up questions.",
			'A choice question always offers custom text: the [Feedback] row in single-select and the [Other] row in multi-select.',
			'For a single-select question, the user can select one option, custom text, or both together.',
			"Use multiSelect: true when options are independent and any combination can be valid. Keep options as distinct answers; do not fold their combinations into additional options.",
			'Set scope to "user" only for a lasting preference that applies across projects. Otherwise leave scope as "project".',
			"Express related decisions as separate options in one multi-select, or as separate questions in separate calls. Do not pre-combine decision dimensions into options.",
			'Present neutral options and let the user analyze them. Do not mark or order options by preference. In the context message and details, state only facts: applicable project rules, constraints, and what each option changes.',
			"Use reasonable defaults for minor choices. Ask when an assumption would materially affect correctness, scope, safety, or user intent.",
			"Use this tool when multiple valid implementation paths exist and the preferred path depends on user choice.",
		].map((guideline) => `ask_user_question: ${guideline}`),
		parameters: AskUserQuestionParams,
		exposure: "model-only",

		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const contextMessage = captureContextMessage(ctx);
			const options = normalizeOptions(params.options);
			const context = params.details?.trim() || undefined;
			const mode: AskUserQuestionMode = options.length === 0 ? "text" : params.multiSelect ? "multi-select" : "single-select";
			const scopeState: ScopeState = { scope: normalizeScope(params.scope) };
			let storeEnabled = false;
			try {
				const state = await resolveStoreState(ctx);
				storeEnabled = Boolean(state.enabled && state.projectPath);
			} catch {
				storeEnabled = false;
			}
			const dialogScopeState = storeEnabled ? scopeState : undefined;

			if (signal?.aborted) {
				return recordResult(ctx, params, cancelledResult(params.question, mode, context), scopeState.scope, contextMessage);
			}

			if (!ctx.hasUI || ctx.mode !== "tui") {
				return recordResult(ctx, params, unavailableResult(params.question, mode, "ask_user_question requires interactive mode UI", context), scopeState.scope, contextMessage);
			}

			return withUILock(async () => {
				// Calls can be aborted while another tool holds the shared UI lock.
				if (signal?.aborted) return recordResult(ctx, params, cancelledResult(params.question, mode, context), scopeState.scope, contextMessage);
				if (mode === "text") {
					const answer = await askText(ctx, params.question, context, signal, dialogScopeState);
					if (answer === undefined) {
						return recordResult(ctx, params, cancelledResult(params.question, mode, context), scopeState.scope, contextMessage);
					}
					return recordResult(ctx, params, buildResult(params.question, context, mode, [
						{ type: "text", label: answer.trim(), value: answer.trim() },
					]), scopeState.scope, contextMessage);
				}

				const answers = await askChoice(ctx, params.question, context, options, mode, signal, dialogScopeState);
				if (!answers) {
					return recordResult(ctx, params, cancelledResult(params.question, mode, context), scopeState.scope, contextMessage);
				}
				return recordResult(ctx, params, buildResult(params.question, context, mode, answers), scopeState.scope, contextMessage);
			});
		},

		renderCall(args, theme) {
			const options = normalizeOptions(args.options as Array<{ label: string; value?: string; description?: string }> | undefined);
			let text = theme.fg("toolTitle", theme.bold("ask_user_question ")) + theme.fg("muted", args.question);
			if (options.length > 0) {
				text += theme.fg("dim", args.multiSelect ? " [multi-select]" : " [single-select]");
			}
			if (options.length > 0) {
				const custom = getOtherLabel(options, args.multiSelect ? "Other" : "Feedback");
				const labels = [...options.map((option) => option.label), `[${custom}]`].join(", ");
				text += `\n${theme.fg("dim", `  Options: ${labels}`)}`;
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, _options, theme) {
			const details = result.details as AskUserQuestionResultDetails | undefined;
			if (!details) {
				const first = result.content[0];
				return new Text(first?.type === "text" ? first.text : "", 0, 0);
			}

			if (details.status === "cancelled") {
				return new Text(theme.fg("warning", details.message || "Cancelled"), 0, 0);
			}

			if (details.status === "unavailable") {
				return new Text(theme.fg("warning", details.message || "ask_user_question unavailable"), 0, 0);
			}

			const lines = details.answers.map((answer) => {
				switch (answer.type) {
					case "text":
						return `${theme.fg("success", "✓ ")}${theme.fg("accent", answer.label || "(empty response)")}`;
					case "custom":
						return `${theme.fg("success", "✓ ")}${theme.fg("muted", `${details.mode === "single-select" ? "Feedback" : "Other"}: `)}${theme.fg("accent", answer.label)}`;
					case "option":
						return `${theme.fg("success", "✓ ")}${theme.fg("accent", `${answer.index}. ${answer.label}`)}`;
				}
			});
			return new Text(lines.join("\n"), 0, 0);
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		// Offers run first so accepting the answer store during startup
		// activates question_history in this same session.
		try {
			await reconcileDecisionRule(ctx);
		} catch (error) {
			ctx.ui.notify(`pi-questions: decision-rule setup failed: ${(error as Error).message}`, "error");
		}
		try {
			await syncQuestionHistoryTool(pi, ctx);
		} catch (error) {
			ctx.ui.notify(`pi-questions: answer-store setup failed: ${(error as Error).message}`, "error");
		}
	});
}
