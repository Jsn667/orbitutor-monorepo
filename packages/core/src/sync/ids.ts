/**
 * The forms of the ids that come from another device (ADR 0005, section 3).
 *
 * macOS and Windows normally see `CHAT_ABC.json` and `chat_abc.json` as one
 * file. Thus a new lesson id must have the exact form that the apps make.
 */
import { sha256Hex } from "./hash.ts";

const NEW_FAMILY = /^chat_[0-9a-z]{6,12}_[0-9a-f]{8}$/;
const MESSAGE = /^[A-Za-z0-9_-]{1,128}$/;
const FOLDER = /^folder_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOTE = /^src_[0-9a-f]{12}$/;
const IDEA = /^n_[0-9a-f]{12}$/;
const ARGUMENT = /^arg_(?:[0-9a-f]{12}|[0-9a-f]{64})$/;
const CONTENT = /^arg_[0-9a-f]{64}$/;
const IMAGE = /^[0-9a-f]{64}$/;

const matches = (form: RegExp) => (id: unknown): id is string => typeof id === "string" && form.test(id);

/** The form of each lesson id that the apps make. */
export const isNewFamilyId = matches(NEW_FAMILY);
/** Also the form of side chat ids and delete record ids. */
export const isMessageId = matches(MESSAGE);
export const isFolderId = matches(FOLDER);
export const isNoteId = matches(NOTE);
export const isIdeaId = matches(IDEA);
export const isArgumentId = matches(ARGUMENT);
/** An argument id that the merge made from the content. */
export const isContentId = matches(CONTENT);
export const isImageId = matches(IMAGE);

/** The prefix of the copies. A family can never have it. */
export const isCopyId = (id: string): boolean => id.toLowerCase().startsWith("fork_");

/**
 * True when this device can use a family id from the other device. An older form
 * is permitted only when `known` says that this device has a lesson with exactly
 * this id, also in the Trash.
 */
export function acceptsFamilyId(id: unknown, known: (id: string) => boolean): id is string {
	if (isNewFamilyId(id)) return true;
	return isMessageId(id) && !isCopyId(id) && known(id);
}

/** An existing id that is a different id, but the same file on macOS and Windows. */
export function sameFileId(id: string, existing: Iterable<string>): string | null {
	const lower = id.toLowerCase();
	for (const other of existing) if (other !== id && other.toLowerCase() === lower) return other;
	return null;
}

/** A line break is not possible in an id, so two different pairs never give one text. */
const SEPARATOR = "\n";

/** The record id of a copy. Each device calculates it and never takes it from the other one. */
export function copyId(family: string, ...messageIds: string[]): string {
	return `fork_${sha256Hex([family, ...messageIds].join(SEPARATOR)).slice(0, 32)}`;
}

/** The fixed id of the probe handoff. A copy uses the id of its family. */
export const handoffIdOf = (family: string): string => `steer_probe_${family}`;
