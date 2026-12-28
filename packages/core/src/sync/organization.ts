/**
 * The folders in a sync (ADR 0005, section 6). Pure functions. The higher
 * change number wins. A deleted folder keeps its id and its number.
 *
 * The folder of a lesson belongs to its version (`lesson.ts`). Only the folders
 * and the places of the imported notes are here.
 */
import type { SourceFolder, SourceOrganization, SourcePlacement } from "../source-organization.ts";
import { syncName } from "../lesson-name.ts";
import { cutToBudget, Intake, onWire, type Budget, type Mark } from "./budget.ts";
import { hashOf } from "./hash.ts";
import { compareNumbered, correctNumber, isEarly, nextChange, receivedNumber } from "./lesson.ts";
import { BUDGETS, SYNC_LIMITS } from "./limits.ts";
import { type Arrival, type Numbered, type SyncClock } from "./types.ts";

export interface FolderState {
	name: string;
	parentId: string | null;
	deleted: boolean;
}
export interface SyncFolder extends Numbered<FolderState>, Mark {
	id: string;
	createdAt: string;
	/** The folder of an import on this device. It does not travel. */
	importPath?: string;
}
/** The folder of an imported note, and its display name. */
export interface SyncPlacement extends Numbered<{ folderId: string | null; name?: string }>, Mark {
	id: string;
}
export interface SyncOrganization {
	folders: SyncFolder[];
	placements: SyncPlacement[];
}
export const emptyOrganization = (): SyncOrganization => ({ folders: [], placements: [] });

/** What travels: no import path and no carrier. */
export const wireOrganization = ({ folders, placements }: SyncOrganization): SyncOrganization => ({
	folders: cutToBudget<SyncFolder>(folders, BUDGETS.folders).items.map((item) => {
		const { importPath: _path, ...folder } = onWire<SyncFolder>(item);
		return { ...folder, value: { ...folder.value, name: syncName(folder.value.name) || "?" } };
	}),
	placements: cutToBudget<SyncPlacement>(placements, BUDGETS.places).items.map((item) => {
		const { value, ...place } = onWire<SyncPlacement>(item);
		return { ...place, value: value.name === undefined ? value : { ...value, name: syncName(value.name) || "?" } };
	}),
});

/** How many folders and places have no place in the body. */
export const placesLeftOut = ({ folders, placements }: SyncOrganization): number => cutToBudget<SyncFolder>(folders, BUDGETS.folders).cut + cutToBudget<SyncPlacement>(placements, BUDGETS.places).cut;

/** Two devices with the same hash have the same folders. The order does not matter. */
export function organizationHash(organization: SyncOrganization): string {
	const { folders, placements } = wireOrganization(organization);
	const byId = <T extends { id: string; relayed?: true }>(list: readonly T[]) => list.map((item) => ({ ...item, relayed: undefined })).sort((a, b) => (a.id < b.id ? -1 : 1));
	return hashOf([byId(folders), byId(placements)]);
}

/** The union. A new item can be over the limit of its device. An update always passes. */
function mergeById<T, R extends Numbered<T> & Mark & { id: string }>(own: readonly R[], received: readonly R[], { now, carrier }: Arrival, budget: Budget): { items: Map<string, R>; full: number; early: boolean } {
	const items = new Map(own.map((item) => [item.id, { ...item, ...correctNumber<T>(item, now) }]));
	const intake = new Intake(() => own, budget, carrier);
	for (const item of received) {
		const known = items.get(item.id);
		const checked = { ...item, ...receivedNumber<T>(item, now) };
		if (known) {
			if (compareNumbered(checked, known) > 0) items.set(item.id, { ...known, value: checked.value, change: checked.change, by: checked.by });
		} else if (intake.take(item)) items.set(item.id, { ...checked, carrier });
	}
	return { items, full: intake.full, early: received.some((item) => isEarly(item, now)) };
}

export interface OrganizationMergeResult {
	organization: SyncOrganization;
	/** The new items that this device did not take, because the other device sent too many. */
	full: number;
	/** This device refused a change because of its time. Give it to `settledHashes`. */
	early: boolean;
}

/**
 * The union of the folders. `usedIds` has the folders with a lesson of this
 * device. A delete applies only to an empty folder. The other folder stays, with a new number.
 */
export function mergeOrganization(own: SyncOrganization, received: SyncOrganization, usedIds: ReadonlySet<string>, arrival: Arrival): OrganizationMergeResult {
	const { from, now } = arrival;
	const device: SyncClock["device"] = from === "phone" ? "computer" : "phone";
	const { items: folders, full, early } = mergeById<FolderState, SyncFolder>(own.folders, received.folders, arrival, BUDGETS.folders);
	const places = mergeById<SyncPlacement["value"], SyncPlacement>(own.placements, received.placements, arrival, BUDGETS.places);
	const placements = [...places.items.values()];

	const used = new Set([...usedIds, ...placements.flatMap((place) => (place.value.folderId === null ? [] : [place.value.folderId]))]);
	for (const folder of folders.values()) if (!folder.value.deleted && folder.value.parentId !== null) used.add(folder.value.parentId);
	// A folder that comes back also needs its parent.
	const waiting = [...used];
	for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
		const folder = folders.get(id);
		if (!folder?.value.deleted) continue;
		folders.set(id, { ...folder, value: { ...folder.value, deleted: false }, change: nextChange(folder.change, now), by: device });
		if (folder.value.parentId !== null) waiting.push(folder.value.parentId);
	}
	return { organization: { folders: [...folders.values()], placements }, full: full + places.full, early: early || places.early };
}

/**
 * The folders as the app shows them. A folder with a missing parent, in a circle
 * or on a level that is too deep goes to the top level. The saved records do not
 * change, and the result does not depend on their order. Thus all devices show the same.
 */
export function shownFolders(organization: SyncOrganization): SourceFolder[] {
	const live = new Map(organization.folders.filter((folder) => !folder.value.deleted).map((folder) => [folder.id, folder]));
	const parentOf = (id: string): string | null => {
		const parent = live.get(id)!.value.parentId;
		return parent !== null && live.has(parent) ? parent : null;
	};
	const shown = new Map<string, { parentId: string | null; level: number }>();
	for (const id of live.keys()) {
		// The way up to a folder that is ready, to the top level or to a circle.
		const way: string[] = [];
		const onWay = new Set<string>();
		let next: string | null = id;
		while (next !== null && !shown.has(next) && !onWay.has(next)) {
			way.push(next);
			onWay.add(next);
			next = parentOf(next);
		}
		if (next !== null && onWay.has(next)) for (const member of way.splice(way.indexOf(next))) shown.set(member, { parentId: null, level: 1 });
		for (const folder of way.reverse()) {
			const parentId = parentOf(folder);
			const level = parentId === null ? 1 : shown.get(parentId)!.level + 1;
			shown.set(folder, level > SYNC_LIMITS.folderLevels ? { parentId: null, level: 1 } : { parentId, level });
		}
	}
	return [...live.values()].map(({ id, createdAt, importPath, value }) => ({
		id,
		name: value.name,
		parentId: shown.get(id)!.parentId,
		createdAt,
		...(importPath === undefined ? {} : { importPath }),
	}));
}

/** The organization that the screens read. `lessons` has the folder of each lesson record. */
export function shownOrganization(organization: SyncOrganization, lessons: ReadonlyMap<string, string | null>): SourceOrganization {
	const folders = shownFolders(organization);
	const ids = new Set(folders.map((folder) => folder.id));
	const inFolder = (folderId: string | null) => (folderId !== null && ids.has(folderId) ? folderId : null);
	const placements: [string, SourcePlacement][] = organization.placements.map(({ id, value }) => [id, { ...value, folderId: inFolder(value.folderId) }]);
	for (const [id, folderId] of lessons) placements.push([id, { folderId: inFolder(folderId) }]);
	return { version: 1, folders, placements: Object.fromEntries(placements) };
}
