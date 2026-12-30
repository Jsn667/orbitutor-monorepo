/**
 * The folders on this phone (ADR 0005, section 6): what the home list and the
 * graph read, and the changes of the learner. The rules for an empty folder and
 * for a circle are those of the desktop (packages/core/src/source-organization.ts).
 */
import {
	canMoveFolder,
	folderIsEmpty,
	parseOrganizationAction,
	type OrganizationAction,
	type SourceDirectory,
	type SourceOrganization,
} from "@orbitutor/core/source-organization";
import { cutName } from "@orbitutor/core/lesson-name";
import type { SyncClock, SyncFolder } from "@orbitutor/core/sync/index";

import { MAX_FOLDERS } from "@/lib/folder-actions";
import { emit } from "@/lib/shared";
import { LessonUnavailableError } from "@/store/family-store";
import type { LocalStore } from "@/store/local-store";
import { syncRules } from "@/store/sync-rules";

import { SoloRefusal, type SoloCode } from "./solo-refusal";

/** The refusal for a lesson that this app cannot change. Another error passes. */
export const lessonRefusal = (error: unknown): unknown => {
	if (!(error instanceof LessonUnavailableError)) return error;
	const codes: Record<typeof error.state, SoloCode> = {
		missing: "lessonGone",
		newer: "lessonNewer",
		unreadable: "lessonBroken",
	};
	return new SoloRefusal(codes[error.state], error);
};

/** Says why the app cannot read a lesson of this phone. */
export function mustRead(chats: Pick<LocalStore["chats"], "getChat">, id: string): void {
	let isThere: boolean;
	try {
		isThere = chats.getChat(id) !== null;
	} catch (error) {
		throw new SoloRefusal("lessonBroken", error);
	}
	if (!isThere) throw new SoloRefusal("lessonNewer");
}

export type PhoneFolders = ReturnType<typeof createPhoneFolders>;

export function createPhoneFolders(
	{ chats, db, sync }: Pick<LocalStore, "chats" | "db" | "sync">,
	now: () => number = Date.now,
) {
	const { families } = sync;
	const organizationNow = (): SourceOrganization =>
		syncRules().shownOrganization(sync.organization.read(), families.folders());

	function directory(): SourceDirectory {
		return {
			organization: organizationNow(),
			sources: chats
				.listChats()
				.filter((c) => chats.isPhoneLesson(c.id))
				.map((c) => ({
					id: c.id,
					kind: "chat",
					chatKind: c.kind,
					label: c.title,
					createdAt: c.createdAt,
				})),
		};
	}

	function changeFolder(id: string, value: Partial<SyncFolder["value"]>): void {
		const clock: SyncClock = { now: now(), device: "phone" };
		const saved = sync.organization.read();
		sync.organization.save({
			...saved,
			folders: saved.folders.map((folder) =>
				folder.id === id
					? {
							...syncRules().asOwn<SyncFolder>(folder),
							value: { ...folder.value, ...value },
							change: syncRules().nextChange(folder.change, clock.now),
							by: clock.device,
						}
					: folder,
			),
		});
	}

	function createFolder(name: string, parentId: string | null): string {
		const clock: SyncClock = { now: now(), device: "phone" };
		const saved = sync.organization.read();
		const folder: SyncFolder = {
			id: `folder_${crypto.randomUUID()}`,
			createdAt: new Date(clock.now).toISOString(),
			value: { name: cutName(name), parentId, deleted: false },
			change: syncRules().nextChange(0, clock.now),
			by: clock.device,
		};
		sync.organization.save({ ...saved, folders: [...saved.folders, folder] });
		return folder.id;
	}

	function apply(action: OrganizationAction): string | undefined {
		const shown = organizationNow();
		const mustHave = (id: string | null) => {
			if (id !== null && !shown.folders.some((folder) => folder.id === id))
				throw new SoloRefusal("folderGone");
		};
		switch (action.action) {
			case "create-folder":
				mustHave(action.parentId);
				if (shown.folders.length >= MAX_FOLDERS) throw new SoloRefusal("folderLimit");
				return createFolder(action.name, action.parentId);
			case "rename-folder":
				mustHave(action.id);
				return void changeFolder(action.id, { name: cutName(action.name) });
			case "delete-folder":
				mustHave(action.id);
				// The places also have the imported notes, which the lists of the phone do not show.
				if (!folderIsEmpty(shown, action.id, new Set(Object.keys(shown.placements))))
					throw new SoloRefusal("folderFull");
				return void changeFolder(action.id, { deleted: true });
			case "rename-source":
				if (!chats.isPhoneLesson(action.id)) throw new SoloRefusal("lessonGone");
				mustRead(chats, action.id);
				return void chats.renameChat(action.id, cutName(action.name));
			case "move":
				mustHave(action.parentId);
				if (action.kind === "source") return families.moveToFolder(action.id, action.parentId)!;
				mustHave(action.id);
				if (!canMoveFolder(shown, action.id, action.parentId))
					throw new SoloRefusal("folderInside");
				return void changeFolder(action.id, { parentId: action.parentId });
		}
	}

	return {
		directory,
		/** One change of the learner. It gives the new folders, as the desktop does. */
		change(raw: unknown): SourceDirectory & { createdFolderId?: string } {
			let created: string | undefined;
			const action = parseOrganizationAction(raw);
			try {
				created = db.transaction(() => apply(action));
			} catch (error) {
				const refusal = lessonRefusal(error);
				throw refusal instanceof SoloRefusal ? refusal : new SoloRefusal("save", error);
			}
			if (action.action === "rename-source") emit("chats-changed", {});
			emit("sources-changed", {});
			return { ...directory(), ...(created ? { createdFolderId: created } : {}) };
		},
	};
}
