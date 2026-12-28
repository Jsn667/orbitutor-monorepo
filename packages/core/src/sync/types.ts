/**
 * The records of the two-way sync (ADR 0005). Pure types.
 *
 * The desktop store, the phone store and the sync routes use them. The files
 * and the tables of a store can have another shape.
 */
import type { ChatDeleteMode } from "../graph-deletion.ts";
import type { ChatRecord, ExtractionRunUsage, SideChatThread, TurnUsage } from "../contracts/chat.ts";
import type { LhMessage } from "../native-messages.ts";

export type DeviceKind = "computer" | "phone";

/** A name or a folder with its change number. The higher number wins. */
export interface Numbered<T> {
	value: T;
	/** The time of the change in milliseconds, or the last number plus 1. */
	change: number;
	/** The device that made the change. With equal numbers, a computer wins. */
	by: DeviceKind;
}

/** One version of a lesson. Two versions of a lesson are one family. */
export interface SyncVersion extends Pick<ChatRecord, "createdAt" | "updatedAt" | "kind" | "practiceSource" | "tree" | "imageSnapshots"> {
	messages: LhMessage[];
	/** The name and the folder belong to the version, not to its record id. */
	name: Numbered<string>;
	folder: Numbered<string | null>;
	turns: TurnUsage[];
	extractions: ExtractionRunUsage[];
	sideChats: SideChatThread[];
}

/** A version in the Trash of this device. The Trash does not travel. */
export interface TrashedVersion {
	version: SyncVersion;
	/** The days that are left. Null: the learner did not select "OK" on the notice yet. */
	daysLeft: number | null;
}

/** A delete by the learner, as it travels. It has no text. */
export interface WireDelete {
	id: string;
	family: string;
	/** The messages of the deleted version, without the machine entries at the end. */
	messageIds: string[];
	mode: ChatDeleteMode;
	/** "Restore" sets it to true. It never becomes false again. */
	cancelled: boolean;
}

/** A delete record on this device. */
export interface DeleteRecord extends WireDelete {
	/** The record covers a version that this device has or had. Only then it hides ideas. */
	held: boolean;
}

/** All that a device knows of one lesson. */
export interface SyncFamily {
	/** The id that the lesson got when it was made. */
	id: string;
	/** The versions in the lessons, in their order. The first one has the family id. */
	versions: SyncVersion[];
	trash: TrashedVersion[];
	deletes: DeleteRecord[];
	/** Message id to the different message of the other device. This device keeps its own text. */
	otherTexts: Map<string, LhMessage>;
}

/** What one device sends of a family. */
export interface WireFamily {
	versions: SyncVersion[];
	deletes: WireDelete[];
}

/** The clock of this device, in milliseconds. */
export interface SyncClock {
	now: number;
	device: DeviceKind;
}

/** Why a device refuses a record. It is a code with no text of the learner. */
export type RefusalCode =
	| "shape"
	| "role"
	| "custom-type"
	| "field"
	| "id"
	| "double-id"
	| "time"
	| "side-chat"
	| "too-large"
	| "too-deep"
	| "too-many";

/** The record stays on its own device. The learner sees error state 16. */
export class SyncRefusal extends Error {
	readonly code: RefusalCode;
	constructor(code: RefusalCode) {
		super(`The sync refused a record: ${code}`);
		this.name = "SyncRefusal";
		this.code = code;
	}
}
