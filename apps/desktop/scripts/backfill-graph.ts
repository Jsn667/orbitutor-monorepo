/**
 * One-time backfill: wipe the legacy ledgers and re-extract every chat with
 * the redesigned pipeline (vision §1, commit b07c907). Run from the master
 * tree only — data never crosses trees:
 *
 *   npx tsx --env-file=.env.local scripts/backfill-graph.ts
 */
// First: the desktop's folders (the stores read them while they load).
import "../src/server/app-paths.ts";
import { chatStore } from "@orbitutor/server/store/chats.ts";
import { graphStore } from "@orbitutor/server/store/graph.ts";
import { createExtractionPipeline } from "@orbitutor/server/agent/subagents/extraction.ts";
import { getGraph } from "@orbitutor/core/graph";
import { effectiveSettings } from "@orbitutor/server/server/stores.ts";
import { installDesktopBasics } from "../src/server/basics.ts";
import { bootDesktop } from "../src/server/boot.ts";

// The desktop's registrations into the shared packages (app info, providers).
installDesktopBasics();
bootDesktop();

async function main() {
	const only = process.argv[2]; // optional: extract just one chat id
	const chats = only ? chatStore.listChats().filter((c) => c.id === only) : chatStore.listChats();
	console.log(`[backfill] ${chats.length} chats to extract`);
	const pipeline = createExtractionPipeline({
		chatStore,
		graphStore,
		// Live budget: the graph section's setting, same as the app's trigger
		getChunkTokens: () => effectiveSettings().graph.extractionChunkTokens,
	});
	for (const chat of chats) {
		const t0 = Date.now();
		try {
			const stats = await pipeline.runExtraction(chat.id);
			console.log(
				`[backfill] ${chat.id} (${chat.title.slice(0, 40)}): ` +
					`${stats.nodes} nodes, ${stats.chains ?? 0} chains in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
			);
		} catch (err) {
			console.error(`[backfill] ${chat.id} FAILED:`, err);
		}
	}
	const graph = getGraph(graphStore);
	console.log(
		`[backfill] done: ${graph.nodes.length} nodes, ${graph.chains.length} chains`,
	);
}

main();
