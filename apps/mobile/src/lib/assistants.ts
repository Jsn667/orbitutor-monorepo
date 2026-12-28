/**
 * The assistants (sub-agents) in the transcript: one row for each start, and a
 * row for a research brief (issue 12 F1). The desktop draws them in
 * packages/ui components/artifacts/dispatch-card.tsx and steer-card.tsx. A
 * figure and a demo have their own rows (artifacts.ts).
 */
import {
	isModelsRefusal,
	isProviderKeyRefusal,
	type JobRecord,
	type LhViewMessage,
} from "./shared";

/** The tools that start an assistant, with the desktop's names. */
export const ASSISTANT_NAMES = {
	research: "Research agent",
	demo: "Demo agent",
	visual: "Figure agent",
	pdf: "PDF reader",
} as const;
export type AssistantKind = keyof typeof ASSISTANT_NAMES;
export const isAssistant = (name: unknown): name is AssistantKind =>
	typeof name === "string" && Object.hasOwn(ASSISTANT_NAMES, name);

export type AssistantState = "running" | "finished" | "failed" | "setup" | "aborted";

export type AssistantRows =
	| { kind: "assistant"; id: string; toolCallId: string; what: AssistantKind; end?: AssistantState }
	| { kind: "assistant-aborted"; id: string; what: AssistantKind | null }
	| { kind: "research"; id: string; brief: string; sources: number }
	| { kind: "research-failed"; id: string };

type Part = LhViewMessage["parts"][number];
type Data = { kind?: unknown; result?: Record<string, unknown> | null; failure?: unknown } | null;

/** The desktop's rule for a failed result (isSubagentFailure), for data that the phone does not trust. */
function failed({ kind, result }: NonNullable<Data>): boolean {
	const text = (name: string) => (typeof result?.[name] === "string" ? String(result[name]) : "");
	if (kind === "demo") return !text("html");
	if (kind === "visual") return !text("svg");
	return !text("brief") || /^(Research|PDF) failed:/i.test(text("brief"));
}

/** The end of each assistant whose result is in the lesson, by its tool call. */
export function assistantEnds(messages: readonly LhViewMessage[]): Map<string, AssistantState> {
	const ends = new Map<string, AssistantState>();
	for (const m of messages) {
		const call = (m.metadata as { subagentResult?: { toolCallId?: unknown } } | undefined)
			?.subagentResult?.toolCallId;
		if (typeof call !== "string") continue;
		const data = m.parts.find((p) => p.type === "data-subagent-artifact")?.data as Data;
		const stop = m.parts.find((p) => p.type === "data-subagent-aborted")?.data as Data;
		if (stop && typeof stop.failure !== "string") ends.set(call, "aborted");
		else ends.set(call, data && !failed(data) ? "finished" : "failed");
	}
	return ends;
}

/** The row of a research brief. Null: this part is not one. */
export function researchRow(part: Part, id: string): AssistantRows | null {
	const data = part.data as Data;
	if (data?.kind !== "research") return null;
	// The text of a failure is for the teacher, not for the learner.
	if (failed(data)) return { kind: "research-failed", id };
	const { brief, sources } = data.result!;
	return {
		kind: "research",
		id,
		brief: String(brief),
		sources: Array.isArray(sources) ? sources.length : 0,
	};
}

/** The row of an assistant that the learner stopped, or that the computer lost. */
export function abortedRow(part: Part, id: string): AssistantRows {
	const data = part.data as Data;
	const what = isAssistant(data?.kind) ? data.kind : null;
	return typeof data?.failure === "string" && what
		? { kind: "assistant", id, toolCallId: "", what, end: "failed" }
		: { kind: "assistant-aborted", id, what };
}

/** What the card of an assistant shows now. The job knows more than the transcript. */
export function assistantState(
	job: JobRecord | undefined,
	end: AssistantState | undefined,
): AssistantState {
	if (!job) return end ?? "running";
	if (job.status === "running") return "running";
	if (end === "aborted" || job.activity === "aborted") return "aborted";
	if (isModelsRefusal(job.error) || isProviderKeyRefusal(job.error)) return "setup";
	return job.status === "error" ? "failed" : "finished";
}
