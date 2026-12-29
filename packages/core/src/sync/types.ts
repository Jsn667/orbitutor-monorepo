/**
 * The records of the two-way sync (ADR 0005). Pure types.
 *
 * The desktop store, the phone store and the sync routes use them. The files
 * and the tables of a store can have another shape.
 */
import type { ChatDeleteMode } from "../graph-deletion.ts";
import type { ChatRecord, ExtractionRunUsage, ImageSnapshot, SideChatMessage, SideChatThread, TurnUsage } from "../contracts/chat.ts";
import type { LhMessage } from "../native-messages.ts";
import type { Mark, Marked } from "./budget.ts";

export type DeviceKind = "computer" | "phone";

/** A name or a folder with its change number. The higher number wins. */
export interface Numbered<T> {
	value: T;
	/** The time of the change in milliseconds, or the last number plus 1. */
	change: number;
	/** The device that made the change. With equal numbers, a computer wins. */
	by: DeviceKind;
}

/** A side chat. Each message has a mark of its own. */
export type SyncSideChat = Marked<Omit<SideChatThread, "messages"> & { messages: Marked<SideChatMessage>[] }>;

/** One version of a lesson. Two versions of a lesson are one family. */
export interface SyncVersion extends Pick<ChatRecord, "createdAt" | "updatedAt" | "kind" | "practiceSource" | "tree">, Mark {
	messages: LhMessage[];
	/** The name and the folder belong to the version, not to its record id. */
	name: Numbered<string>;
	folder: Numbered<string | null>;
	/** An item from another device has a mark. A version that the learner continues on this device has none. */
	turns: Marked<TurnUsage>[];
	extractions: Marked<ExtractionRunUsage>[];
	sideChats: SyncSideChat[];
	imageSnapshots?: Record<string, Marked<ImageSnapshot>>;
}

/** A version as a merge gives it. The store of the computer saves `waits`. The store of the phone does not have it yet (S6). */
export interface MergedVersion extends SyncVersion {
	/**
	 * Only for a version of the learner: another device added its last messages.
	 * Thus nothing in it starts by itself until the learner continues it. It does not travel.
	 */
	waits?: true;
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
	relayed?: true;
}

/** A delete record on this device. The other fields do not travel. */
export interface DeleteRecord extends WireDelete, Mark {
	/** The messages that were in a version of this device when the record moved it. Only these hide ideas. */
	heldIds: string[];
	/** The record deleted a version on its arrival, or a restore cancelled it here. The other devices must get it. */
	applied?: true;
	/**
	 * Another device cancelled this "keep" when no version was here for a notice.
	 * Thus the ideas with no message id stay visible on this device. The mark
	 * ends when a version of the lesson is here again.
	 */
	keepsRest?: true;
}

/** A different text for a message that this device has. */
export interface OtherText {
	/** The device that sent the text. Each device has at most one text for a message. */
	carrier: string;
	message: LhMessage;
}

/** All that a device knows of one lesson. */
export interface SyncFamily {
	/** The id that the lesson got when it was made. */
	id: string;
	/** The versions in the lessons, in their order. The first one has the family id. */
	versions: SyncVersion[];
	trash: TrashedVersion[];
	deletes: DeleteRecord[];
	/** What other devices have in place of the text of this device. The lesson shows it at the message. */
	otherTexts: OtherText[];
}

/** What one device sends of a family. */
export interface WireFamily {
	versions: SyncVersion[];
	deletes: WireDelete[];
}

/** The device that sent the data, and the time on this device. */
export interface Arrival {
	/** The strict rules apply to a phone. A phone gets data only from computers, and a computer only from phones. */
	from: DeviceKind;
	/** The id of the device that sent the data. */
	carrier: string;
	/** In milliseconds. */
	now: number;
}

/** The clock of this device. */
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
