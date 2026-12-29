import type { LocalStore } from "@/store/local-store";

/**
 * The graph as the learner and the teacher see it: without the ideas of the
 * deleted lessons, and without the redundant arguments. Each read asks again,
 * and the view keeps its result until the store changes.
 */
export function shownGraph({ graph, sync }: Pick<LocalStore, "graph" | "sync">): typeof graph {
	return {
		...graph,
		readNodes: () => sync.graph.view()?.nodes ?? graph.readNodes(),
		readChains: () => sync.graph.view()?.chains ?? graph.readChains(),
	};
}
