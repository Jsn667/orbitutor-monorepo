import type { PluginGraphFileData, PluginLearningData } from "@orbitutor/core/plugins";
import type { ChatStore, GraphStore } from "@orbitutor/core/ports";
import { graphSnapshot } from "@orbitutor/core/graph";
import { asOwn } from "@orbitutor/core/sync/index";
import { withoutMarks } from "../store/record-sync.ts";

export interface PluginLearningDeps {
	directory: string;
	chatStore: ChatStore;
	graphStore: GraphStore;
	isBusy(id: string): boolean;
	isCompacting(id: string): boolean;
	readMetadata(name: "render-settings.json" | "format.json"): unknown;
}

/** A deliberately thin, read-only facade. Every read is fresh; this is not a
 * transaction spanning several files. Native transcript content is preserved.
 * Raw ledgers use the same version guards and validation as the core store. */
export function createPluginLearningData(deps: PluginLearningDeps): PluginLearningData {
	const readers: { [K in keyof PluginGraphFileData]: () => PluginGraphFileData[K] } = {
		"nodes.jsonl": () => deps.graphStore.readNodes(),
		"chains.jsonl": () => deps.graphStore.readChains(),
		"sessions.jsonl": () => deps.graphStore.readCheckpoints().map(asOwn),
		"coverage.jsonl": () => deps.graphStore.readCoverage().map(asOwn),
		"sources.json": () => deps.graphStore.readSources(),
		"positions.json": () => deps.graphStore.readPositions(),
		"render-settings.json": () => deps.readMetadata("render-settings.json"),
		"format.json": () => deps.readMetadata("format.json"),
	};
	return {
		directory: deps.directory,
		listSessions: () => deps.chatStore.listChats().map((s) => ({ ...s, busy: deps.isBusy(s.id), compacting: deps.isCompacting(s.id) })),
		getSession: (id) => {
			if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid learning session id");
			const chat = deps.chatStore.getChat(id);
			return chat && withoutMarks(chat);
		},
		graph: () => graphSnapshot({ chatStore: deps.chatStore, graphStore: deps.graphStore }),
		readGraphFile: (name) => {
			if (!Object.hasOwn(readers, name)) throw new Error("Unknown learning-data file");
			return readers[name]();
		},
	};
}
