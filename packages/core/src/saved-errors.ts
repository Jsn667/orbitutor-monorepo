import type { ChatRecord, JobRecord } from "./contracts.ts";
import { savedErrorText } from "./provider-error-text.ts";

/** An assistant message as pi-ai makes it. `diagnostics` has the provider's raw
 *  error, and no code of the app reads it. */
interface FailedMessage { errorMessage?: unknown; diagnostics?: unknown }

/** Older app versions saved the provider's own words. The stores call these
 *  functions on each record that they read, so the next write saves it clean.
 *  They change the given record. */
export function cleanMessageErrors(message: FailedMessage, rule: (text: string) => string = savedErrorText): void {
	if (typeof message.errorMessage === "string") message.errorMessage = rule(message.errorMessage);
	delete message.diagnostics;
}

export function cleanChatErrors<T extends Partial<Pick<ChatRecord, "messages" | "sideChats">>>(record: T): T {
	for (const message of record.messages ?? []) if (message.role === "assistant") cleanMessageErrors(message);
	for (const thread of record.sideChats ?? []) {
		for (const message of [...thread.messages, ...(thread.contextSnapshot ?? [])]) if (message.error) message.error = savedErrorText(message.error);
	}
	return record;
}

const FAILURE = /^((?:Research|PDF) failed: |FAILED: )([\s\S]*)$/;
const cleanFailure = (text: string) => text.replace(FAILURE, (_all, start: string, reason: string) => start + savedErrorText(reason));

export function cleanJobErrors<T extends Pick<JobRecord, "error" | "result">>(job: T): T {
	if (job.error) job.error = FAILURE.test(job.error) ? cleanFailure(job.error) : savedErrorText(job.error);
	const result = job.result as Record<string, unknown> | null | undefined;
	if (typeof result !== "object" || result === null) return job;
	for (const field of ["brief", "notes"]) if (typeof result[field] === "string") result[field] = cleanFailure(result[field]);
	return job;
}
