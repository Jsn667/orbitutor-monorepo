import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS, GRAPH_FORMAT_FILE, RENDER_SETTINGS_FILE } from "../../config.ts";
import packageJson from "../../package.json";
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
import { isTurnRunning } from "./turn-liveness.ts";
import { compactionInFlight } from "./compaction.ts";
import { isHosted } from "./hosted/mode.ts";
import { ensureHostedEventScope } from "./hosted/event-scope.ts";
import { requireUser } from "./hosted/user-context.ts";
import { getLoadedUserData } from "./hosted/user-data.ts";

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
	/** Hosted mode: one runtime per loaded user (userId → runtime). */
	__lhHostedPlugins?: Map<string, Runtime>;
}
interface PluginPaths {
	/** Community packages; plugins-state.json sits beside it. */
	directory: string;
	/** Core plugin data. */
	dataDirectory: string;
	/** The learning-data facade's directory. */
	learningDirectory: string;
}

/** Desktop: the data dir, as before. Hosted: the current user's scratch
 * directory on this machine (hosted/user-data.ts), so no plugin state,
 * enablement or data is shared between users. */
function pluginPaths(): PluginPaths {
	if (!isHosted()) return { directory: pluginDirectory, dataDirectory: core.dataDirectory, learningDirectory: PATHS.data };
	const { scratchDir } = getLoadedUserData(requireUser().userId);
	return {
		directory: path.join(/* turbopackIgnore: true */ scratchDir, "plugins"),
		dataDirectory: path.join(/* turbopackIgnore: true */ scratchDir, "core-plugin-data"),
		learningDirectory: scratchDir,
	};
}

function readMetadata(name: "render-settings.json" | "format.json"): unknown {
	stores.graphFormatStore.assertGraphFormat();
	if (isHosted()) {
		// Hosted graph metadata lives in the user's stores, never on this disk.
		if (name === "render-settings.json") return stores.renderSettingsStore.readRenderSettings();
		throw new Error("format.json is not available to plugins in hosted mode");
	}
	try { return JSON.parse(fs.readFileSync(name === "format.json" ? GRAPH_FORMAT_FILE : RENDER_SETTINGS_FILE, "utf8")); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

/** Build one plugin runtime over `paths`. `userId` (hosted) limits the
 * plugins' event subscriptions to that user's events. */
function createRuntime(paths: PluginPaths, userId?: string): Runtime {
	const coreForUser = { ...core, dataDirectory: paths.dataDirectory };
	const coreData = { directory: paths.dataDirectory, ids: core.ids };
	const learning = createPluginLearningData({
		directory: paths.learningDirectory, chatStore: stores.chatStore, graphStore: stores.graphStore,
		isBusy: isTurnRunning, isCompacting: compactionInFlight, readMetadata,
	});
	const installationErrors: Record<string, string> = Object.create(null);
	const host = createPluginHost({
		directory: paths.directory, core: coreForUser, appVersion: packageJson.version, installationErrors,
		// The process-global runtime owns one admission slot across all plugins
		// and every separately compiled Next route module.
		convertDocument: createPluginDocumentConverter().convert,
		createServices({ manifest, dataDirectory, signal }) {
			const inference = createPluginInference({ signal, dataDirectory });
			const agents = createPluginAgentService({
				store: stores.pluginRecordStores.createPluginAgentRecordStore(path.join(/* turbopackIgnore: true */ dataDirectory, "agents")),
				engineFor: inference.engineFor, onUsage: inference.onUsage, signal,
				onChange: () => { if (!signal.aborted) emit("plugin-message", { pluginId: manifest.id, topic: "agents-changed" }); },
			});
			const workerActivity = registerPluginWorkerActivity({
				pluginId: manifest.id, pluginName: manifest.name, signal,
				cancel: taskId => workers.cancel(taskId),
			});
			const workers = createPluginWorkerService({
				store: stores.pluginRecordStores.createPluginTaskRecordStore(path.join(/* turbopackIgnore: true */ dataDirectory, "tasks")),
				engineFor: inference.engineFor, onUsage: inference.onUsage, signal,
				onChange: workerActivity,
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
		// Hosted: only this user's events (the emitter's stamped scope).
		subscribeEvents: userId === undefined ? subscribe : listener => subscribe(listener, { scope: scope => scope === userId }),
		onChange: () => emit("plugins-changed", {}),
		onNotification: (notification) => emit("plugin-message", notification),
	});
	// Defer recovery/activation until the runtime holder is published.
	const ready = Promise.resolve().then(async () => {
		// Process-wide seam; it resolves the current user's paths per call.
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
 * Hosted: the current user's runtime, created on first use (or by
 * `initializePlugins()` at user load) and disposed by `disposeUserPlugins`. */
function runtime(): Runtime {
	const global = globalThis as typeof globalThis & PluginGlobal;
	if (!isHosted()) {
		if (global.__lhPlugins) return global.__lhPlugins;
		global.__lhPlugins = createRuntime(pluginPaths());
		return global.__lhPlugins;
	}
	const { userId } = requireUser();
	ensureHostedEventScope(); // the runtime's subscriptions filter on the stamp
	const runtimes = global.__lhHostedPlugins ??= new Map();
	let existing = runtimes.get(userId);
	if (!existing) runtimes.set(userId, existing = createRuntime(pluginPaths(), userId));
	return existing;
}

/** Hosted eviction hook: dispose `userId`'s plugin runtime (aborting its
 * activations, agents and workers) and forget it. Resolves at once when the
 * user has none. Desktop never calls it. */
export async function disposeUserPlugins(userId: string): Promise<void> {
	const runtimes = (globalThis as typeof globalThis & PluginGlobal).__lhHostedPlugins;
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
/** Await startup once; actual factories run synchronously during per-turn Agent construction. */
export async function getPluginAgentContributions(): Promise<NonNullable<AgentBuildOptions["pluginContributions"]>> {
	return (await getPluginHost()).agentContributions;
}
/** Await startup before reading canonical truth; the returned resolver itself is synchronous. */
export async function getPluginQuestionTypeResolver(): Promise<Host["resolveQuestionType"]> {
	return (await getPluginHost()).resolveQuestionType;
}
export const pluginTransport = createPluginTransport({ getHost: getPluginHost, directory: pluginDirectory });
