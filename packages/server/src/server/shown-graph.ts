/**
 * The knowledge graph as the learner sees it (ADR 0005, sections 4 and 6). The
 * ideas of a deleted lesson are hidden, and after the first sync also the
 * redundant arguments. The files keep them, so a "Restore" brings them back.
 *
 * Each reader uses `shownGraphStore`. The writers (the merger, the deletes, the
 * layout) use `stores.graphStore`: with the view they would erase hidden lines.
 *
 * An app with no Trash hides nothing, so both stores give the same there.
 */
import type { GraphStore } from "@orbitutor/core/ports";
import type { GraphChain, GraphNode } from "@orbitutor/core/contracts";
import { asOwn, graphView } from "@orbitutor/core/sync/index";
import { registryState } from "../agent/registry-scope.ts";
import { stores } from "./active-stores.ts";

type Shown = Pick<ReturnType<typeof graphView>, "nodes" | "chains"> & { hiddenIds: ReadonlySet<string> };

const cache = () => registryState("__lhShownGraph", () => ({ key: "", shown: null as Shown | null }));

/** Null: nothing is hidden. The view needs a calculation, so it stays in memory until a file changes. */
function shownGraph(): Shown | null {
	const { syncStore, graphStore } = stores;
	if (!syncStore.hasTrash()) return null;
	const hiding = syncStore.hidingStamp();
	if (hiding === "" && !syncStore.isGraphSynced()) return null;
	const key = `${syncStore.graphStamp()}\n${hiding}`;
	const saved = cache();
	if (saved.shown && saved.key === key) return saved.shown;
	const families = syncStore.hidingFamilies();
	const lines = { nodes: graphStore.readNodes(), chains: graphStore.readChains() };
	const view = graphView(lines, (id) => families.get(id));
	// The view goes to the screens, the phone and the plugins. They must not learn the id of a device.
	const plain = <L extends GraphNode | GraphChain>(line: L): L => ({ ...asOwn<L>(line), provenance: line.provenance.map(asOwn) });
	const [nodes, chains] = [view.nodes.map(plain), view.chains.map(plain)];
	const here = new Set([...nodes, ...chains].map((line) => line.id));
	const hiddenIds = new Set([...lines.nodes, ...lines.chains].map((line) => line.id).filter((id) => !here.has(id)));
	saved.shown = { nodes, chains, hiddenIds };
	saved.key = key;
	return saved.shown;
}

/** The ids of the ideas and arguments that the learner does not see now. */
export const hiddenGraphIds = (): ReadonlySet<string> => shownGraph()?.hiddenIds ?? new Set();

/**
 * True when a merge must erase no redundant argument: after the first sync, and
 * also while a deleted lesson hides ideas. A hidden argument could make a
 * visible one redundant, and then "Restore" could not bring it back.
 */
export const keepsRedundantChains = (): boolean => stores.syncStore.isGraphSynced() || stores.syncStore.hidingStamp() !== "";

export const shownGraphStore: GraphStore = {
	...stores.graphStore,
	// A copy of the list: a caller can sort it.
	readNodes: () => [...(shownGraph()?.nodes ?? stores.graphStore.readNodes())],
	readChains: () => [...(shownGraph()?.chains ?? stores.graphStore.readChains())],
	readSources: () => stores.graphStore.readSources().map(asOwn),
	readPositions() {
		const places = stores.graphStore.readPositions();
		const hidden = hiddenGraphIds();
		return hidden.size === 0 ? places : Object.fromEntries(Object.entries(places).filter(([id]) => !hidden.has(id)));
	},
};

/** For `createExtractionPipeline`: what it reads, and what its merge keeps. */
export const shownGraphForExtraction = { shownGraphStore, keepRedundantChains: keepsRedundantChains };
