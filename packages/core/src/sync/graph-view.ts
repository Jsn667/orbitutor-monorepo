/**
 * What the learner sees of the knowledge graph, and what leaves the files after
 * the Trash (ADR 0005, sections 4 and 6). Pure functions.
 */
import type { ProvenancePoint } from "../contracts/graph.ts";
import { withoutEvidence } from "../graph-deletion.ts";
import type { LeftTrash } from "./deletes.ts";
import { shownArguments } from "./graph-arguments.ts";
import type { Carried, GraphLines } from "./graph-lines.ts";
import type { GraphSyncState } from "./graph-transfer.ts";
import type { DeleteRecord, SyncFamily } from "./types.ts";

type FamilyOf = (id: string) => SyncFamily | undefined;
type Evidence = Pick<GraphLines, "nodes" | "chains">;

/** The active records that moved a version of this device. */
const heldRecords = (family: SyncFamily, mode: DeleteRecord["mode"]): DeleteRecord[] =>
	family.deletes.filter((record) => record.mode === mode && !record.cancelled && record.heldIds.length > 0);

/** What a family hides. Null: nothing. */
interface Hidden {
	family: SyncFamily;
	/** The deleted messages that no lesson of this device has. */
	ids: ReadonlySet<string>;
}
function hiddenOf(family: SyncFamily | undefined): Hidden | null {
	const records = family ? heldRecords(family, "delete-nodes") : [];
	if (!family || records.length === 0) return null;
	const live = new Set(family.versions.flatMap((version) => version.messages.map((m) => m.id)));
	return { family, ids: new Set(records.flatMap((record) => record.heldIds).filter((id) => !live.has(id))) };
}

/**
 * Says whether a point is evidence only from deleted messages (section 4).
 *
 * A point with no message id can belong to an older lesson with the same family
 * id. Thus it is hidden only when nothing shows another lesson: no version, no
 * delete that keeps the ideas, and no evidence from another message.
 */
export function hiddenEvidence(lines: Evidence, familyOf: FamilyOf): (point: ProvenancePoint) => boolean {
	const families = new Map<string, Hidden | null>();
	const read = (id: string): Hidden | null => {
		let hidden = families.get(id);
		if (hidden === undefined) families.set(id, (hidden = hiddenOf(familyOf(id))));
		return hidden;
	};
	const withOthers = new Set<string>();
	for (const list of [lines.nodes, lines.chains]) for (const { provenance } of list) for (const { chatId, messageId } of provenance) if (messageId !== "" && read(chatId)?.ids.has(messageId) === false) withOthers.add(chatId);
	return ({ chatId, messageId }) => {
		const hidden = read(chatId);
		if (!hidden) return false;
		if (messageId !== "") return hidden.ids.has(messageId);
		return hidden.family.versions.length === 0 && heldRecords(hidden.family, "preserve-graph").length === 0 && !withOthers.has(chatId);
	};
}

export interface GraphView extends Evidence {
	/** For the notice: how many ideas the deleted lessons hide. */
	hiddenIdeas: number;
}
/** The lines that the app shows. It changes no file. First the deleted lessons, then the redundant arguments. */
export function graphView(lines: Evidence, familyOf: FamilyOf): GraphView {
	const { nodes, chains, deadNodes } = withoutEvidence(lines.nodes, lines.chains, hiddenEvidence(lines, familyOf));
	return { nodes, chains: shownArguments(chains), hiddenIdeas: deadNodes.size };
}

/**
 * Removes the hidden lines of the versions that left the Trash from the files.
 * `left` is the result of `passTrashDay` or `emptyTrash`. It erases only evidence
 * of the messages of these versions. All other hidden lines stay hidden in the files.
 *
 * `states` has the graph state of the phone for each computer. The next sync
 * gets the graph again, because "Restore" on another device can need the lines.
 * A computer gives an empty list.
 */
export function eraseAfterTrash(lines: GraphLines, left: readonly LeftTrash[], states: readonly GraphSyncState[]): { lines: GraphLines; states: GraphSyncState[] } {
	const gone = new Map(left.filter((item) => item.left.length > 0).map((item) => [item.family.id, item]));
	if (gone.size === 0) return { lines, states: [...states] };
	const isHidden = hiddenEvidence(lines, (id) => gone.get(id)?.family);
	const sets = new Map([...gone].map(([id, item]) => [id, erasedOf(item)]));
	const isErased = (point: ProvenancePoint): boolean => {
		const erased = sets.get(point.chatId);
		if (!erased || !isHidden(point)) return false;
		return point.messageId === "" ? erased.withoutMessage : erased.ids.has(point.messageId);
	};
	const { nodes, chains } = withoutEvidence(lines.nodes, lines.chains, isErased);
	const isGone = (line: Carried<{ chatId: string }>) => sets.get(line.chatId)?.complete ?? false;
	return {
		lines: { nodes, chains, coverage: lines.coverage.filter((line) => !isGone(line)), checkpoints: lines.checkpoints.filter((line) => !isGone(line)) },
		states: states.map((state) => ({ ...state, theirs: "" })),
	};
}

/** What of a family leaves the files. */
function erasedOf({ family, left }: LeftTrash): { ids: ReadonlySet<string>; withoutMessage: boolean; complete: boolean } {
	const trashed = new Set(family.trash.flatMap(({ version }) => version.messages.map((m) => m.id)));
	const complete = family.versions.length === 0 && family.trash.length === 0 && family.deletes.some((record) => !record.cancelled && record.heldIds.length > 0);
	// Another device can send a false version and its delete record. Only a delete or a lesson of the learner here proves the rest.
	const isOwn = left.some((version) => version.carrier === undefined) || heldRecords(family, "delete-nodes").some((record) => record.carrier === undefined);
	return { ids: new Set(left.flatMap((version) => version.messages.map((m) => m.id)).filter((id) => !trashed.has(id))), withoutMessage: complete && isOwn, complete };
}
