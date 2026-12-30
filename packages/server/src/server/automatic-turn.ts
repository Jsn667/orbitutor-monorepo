/** No version of another device starts work by itself (ADR 0005, S4). Only the learner starts it. */
import type { ChatRecord } from "@orbitutor/core/contracts";
import type { TurnInput } from "@orbitutor/core/input-events";
import { waitsForLearner } from "../store/record-sync.ts";

/**
 * Refuses a turn that no learner asked for: "continue" of a screen, and the
 * result of a job. The screen shows the text as it is. Status 403 keeps the
 * result of a job for the next turn of the learner.
 */
export function refuseAutomaticTurn(record: ChatRecord, input: Pick<TurnInput, "type">): Response | null {
	if ((input.type !== "continue" && input.type !== "steers") || !waitsForLearner(record)) return null;
	return new Response("This lesson has changes from another device. Send a message to continue it.", { status: 403 });
}
