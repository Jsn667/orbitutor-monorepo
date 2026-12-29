import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS, GRAPH_FORMAT_FILE, RENDER_SETTINGS_FILE } from "#server/config.ts";
import { appInfo } from "#server/app-info.ts";
import { emit, subscribe } from "@orbitutor/core/events";
import { createPluginAgentService } from "../agent/plugin-agents.ts";
import { createPluginWorkerService } from "../agent/plugin-workers.ts";
import { registerJobAbort, unregisterJobAbort } from "../agent/subagents/aborts.ts";
import corePluginIds from "../../core-plugins.json";
import { createPluginLearningData } from "./plugin-learning.ts";
import { createPluginInference } from "./plugin-inference.ts";
import { createPluginBackgroundTool, recoverPluginBackgroundJob } from "./plugin-background-tools.ts";
import { registerPluginWorkerActivity } from "./plugin-worker-activity.ts";
import { deliverJobResult, setPluginJobRecovery } from "./jobs.ts";
import { createPluginHost } from "./plugin-host.ts";
import { createPluginTransport } from "./plugin-transport.ts";
import { createPluginDocumentConverter } from "./plugin-documents.ts";
import type { AgentBuildOptions } from "../agent/teacher-agent.ts";
import { stores } from "./stores.ts";
import { shownGraphStore } from "./shown-graph.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { compactionInFlight } from "./compaction.ts";
import { pluginScope, type PluginPaths, type PluginScopeInstance } from "./plugin-scope.ts";
import type { PluginTransportHost } from "./plugin-transport.ts";

export const pluginDirectory = path.join(/* turbopackIgnore: true */ PATHS.data, "plugins");
// Explicitly staged by build-server, not discovered by Next's filesystem tracer.
const core = {
	directory: path.join(/* turbopackIgnore: true */ PATHS.root, "core-plugins"),
	dataDirectory: path.join(/* turbopackIgnore: true */ PATHS.data, "core-plugin-data"),
	ids: corePluginIds,
};
type Host = ReturnType<typeof createPluginHost>;
interface Runtime { host: Host; ready: Promise<void> }
interface PluginGlobal {
	__lhPlugins?: Runtime;
	/** Scoped runtimes (plugin-scope.ts): scope id → runtime. */
	__lhScopedPlugins?: Map<string, Runtime>;
}

/** The process-wide runtime's paths: the data dir, as before. A scoped
 * runtime's come from the installed plugin scope (plugin-scope.ts), so no
 * plugin state, enablement or data is shared between scopes. */
function pluginPaths(): PluginPaths {
	if (!pluginScope().scoped()) return { directory: pluginDirectory, dataDirectory: core.dataDirectory, learningDirectory: PATHS.data };
	return pluginScope().current().paths();
}

/** Scoped: the scope's sync after a plugin backend call (awaited, like a
 * flush). Process-wide: nothing. */
async function syncAfterPluginCall<T>(work: () => Promise<T>): Promise<T> {
	if (!pluginScope().scoped()) return work();
	const instance = pluginScope().current();
	try {
		return await work();
	} finally {
		await instance.syncAfterCall();
	}
}

function readMetadata(name: "render-settings.json" | "format.json"): unknown {
	stores.graphFormatStore.assertGraphFormat();
	if (pluginScope().scoped()) {
		// A scoped runtime's graph metadata lives in the stores, never on this disk.
		if (name === "render-settings.json") return stores.renderSettingsStore.readRenderSettings();
		return stores.graphFormatStore.readGraphFormat();
	}
	try { return JSON.parse(fs.readFileSync(name === "format.json" ? GRAPH_FORMAT_FILE : RENDER_SETTINGS_FILE, "utf8")); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

/** Build one plugin runtime over `paths`. A scoped runtime (`instance`)
 * receives only the events stamped with its scope id. */
function createRuntime(paths: PluginPaths, instance?: PluginScopeInstance): Runtime {
	// Scoped: background plugin work (agents, workers) runs the scope's sync
	// when it changes state; not awaited by anyone.
	const backgroundSync = instance === undefined ? () => {} : () => instance.syncInBackground();
	const coreForUser = { ...core, dataDirectory: paths.dataDirectory };
	const coreData = { directory: paths.dataDirectory, ids: core.ids };
	const learning = createPluginLearningData({
		directory: paths.learningDirectory, chatStore: stores.chatStore, graphStore: shownGraphStore,
		isBusy: isTurnRunning, isCompacting: compactionInFlight, readMetadata,
	});
	const installationErrors: Record<string, string> = Object.create(null);
	const host = createPluginHost({
		directory: paths.directory, core: coreForUser, appVersion: appInfo().version, installationErrors,
		// The process-global runtime owns one admission slot across all plugins
		// and every separately compiled Next route module.
		convertDocument: createPluginDocumentConverter().convert,
		createServices({ manifest, dataDirectory, signal }) {
			const inference = createPluginInference({ signal, dataDirectory });
			const agents = createPluginAgentService({
				store: stores.pluginRecordStores.createPluginAgentRecordStore(path.join(/* turbopackIgnore: true */ dataDirectory, "agents")),
				engineFor: inference.engineFor, onUsage: inference.onUsage, signal,
				onChange: () => { backgroundSync(); if (!signal.aborted) emit("plugin-message", { pluginId: manifest.id, topic: "agents-changed" }); },
			});
			const workerActivity = registerPluginWorkerActivity({
				pluginId: manifest.id, pluginName: manifest.name, signal,
				cancel: taskId => workers.cancel(taskId),
			});
			const workers = createPluginWorkerService({
				store: stores.pluginRecordStores.createPluginTaskRecordStore(path.join(/* turbopackIgnore: true */ dataDirectory, "tasks")),
				engineFor: inference.engineFor, onUsage: inference.onUsage, signal,
				onChange: (metadata) => {
					if (metadata.status !== "queued" && metadata.status !== "running") backgroundSync();
					workerActivity(metadata);
				},
			});
			return { learning, inference: inference.inference, agents, workers,
				createBackgroundTool(context, definition) {
					return createPluginBackgroundTool({
						pluginId: manifest.id, context, definition, workers, signal, jobStore: stores.jobStore,
						deliver: deliverJobResult, isActive: () => !signal.aborted,
						registerAbort: registerJobAbort, unregisterAbort: unregisterJobAbort,
					});
				},
			};
		},
		// Scoped: only this scope's events (the emitter's stamped scope).
		subscribeEvents: instance === undefined ? subscribe : listener => subscribe(listener, { scope: scope => scope === instance.id }),
		onChange: () => emit("plugins-changed", {}),
		onNotification: (notification) => emit("plugin-message", notification),
	});
	// Defer recovery/activation until the runtime holder is published.
	const ready = Promise.resolve().then(async () => {
		// Process-wide seam; it resolves the current scope's paths per call.
		setPluginJobRecovery(job => recoverPluginBackgroundJob(job, {
			jobStore: stores.jobStore, deliver: deliverJobResult,
			readTask: (pluginId, taskId, requestId) => {
				const current = pluginPaths();
				return stores.pluginRecordStores.readPluginTaskRecord(current.directory, pluginId, taskId, requestId, { directory: current.dataDirectory, ids: core.ids });
			},
			registerAbort: registerJobAbort, unregisterAbort: unregisterJobAbort,
		}));
		// Exclusive bootstrap sweep, including disabled packages whose services
		// will not construct. Read-only job recovery never activates plugin code.
		for (const [id, error] of Object.entries(stores.pluginRecordStores.recoverPluginTaskRecords(paths.directory, coreData))) {
			installationErrors[id] = `Task recovery failed: ${error}`;
		}
		await host.initialize();
	});
	return { host, ready };
}

/** Single composition for every Next entry. Importing this module does not load
 * plugin code or touch plugin storage; instrumentation (or a route) initializes it.
 * Scoped (plugin-scope.ts): the current scope's runtime, created on first use
 * (or by `initializePlugins()` at user load) and disposed by `disposeUserPlugins`. */
function runtime(): Runtime {
	const global = globalThis as typeof globalThis & PluginGlobal;
	if (!pluginScope().scoped()) {
		if (global.__lhPlugins) return global.__lhPlugins;
		global.__lhPlugins = createRuntime(pluginPaths());
		return global.__lhPlugins;
	}
	const instance = pluginScope().current(); // throws without a request context
	const runtimes = global.__lhScopedPlugins ??= new Map();
	let existing = runtimes.get(instance.id);
	if (!existing) runtimes.set(instance.id, existing = createRuntime(instance.paths(), instance));
	return existing;
}

/** Eviction hook of a scoped app: dispose scope `userId`'s plugin runtime
 * (aborting its activations, agents and workers) and forget it. Resolves at
 * once when it has none. The desktop never calls it. */
export async function disposeUserPlugins(userId: string): Promise<void> {
	const runtimes = (globalThis as typeof globalThis & PluginGlobal).__lhScopedPlugins;
	const existing = runtimes?.get(userId);
	if (!existing) return;
	runtimes!.delete(userId);
	await existing.ready.catch(() => {});
	await existing.host.dispose();
}

export async function initializePlugins(): Promise<void> { await runtime().ready; }
export async function getPluginHost(): Promise<Host> {
	const { host, ready } = runtime();
	await ready;
	return host;
}
/** Await startup once; actual factories run synchronously during per-turn Agent construction.
 * Scoped: each plugin tool call runs the scope's sync before its result returns. */
export async function getPluginAgentContributions(): Promise<NonNullable<AgentBuildOptions["pluginContributions"]>> {
	const contributions = (await getPluginHost()).agentContributions;
	if (!pluginScope().scoped()) return contributions;
	return (context, reservedToolNames) => {
		const result = contributions(context, reservedToolNames);
		return {
			...result,
			tools: result.tools.map((tool) => {
				const wrapped = Object.create(Object.getPrototypeOf(tool), Object.getOwnPropertyDescriptors(tool)) as typeof tool;
				wrapped.execute = (...args: Parameters<typeof tool.execute>) => syncAfterPluginCall(() => tool.execute(...args));
				return wrapped;
			}),
		};
	};
}
/** Await startup before reading canonical truth; the returned resolver itself is synchronous. */
export async function getPluginQuestionTypeResolver(): Promise<Host["resolveQuestionType"]> {
	return (await getPluginHost()).resolveQuestionType;
}
/** The transport's host. Scoped: every backend call (operations, enable,
 * refresh, document conversion) runs the scope's sync before the response. */
async function getTransportHost(): Promise<PluginTransportHost> {
	const host = await getPluginHost();
	if (!pluginScope().scoped()) return host;
	return {
		list: () => host.list(),
		conflicts: () => host.conflicts(),
		asset: (id, segments) => host.asset(id, segments),
		refresh: () => syncAfterPluginCall(() => host.refresh()),
		setEnabled: (id, enabled) => syncAfterPluginCall(() => host.setEnabled(id, enabled)),
		call: (id, operation, input) => syncAfterPluginCall(() => host.call(id, operation, input)),
		convertDocument: (id, request) => syncAfterPluginCall(() => host.convertDocument(id, request)),
	};
}
export const pluginTransport = createPluginTransport({ getHost: getTransportHost, directory: pluginDirectory, hideDirectory: () => pluginScope().scoped() });
