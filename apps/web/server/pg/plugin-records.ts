/**
 * Plugin agent and task records — the hosted Postgres adapter (WS2a) for the
 * `pluginRecordStores` member of Stores. Same semantics as the fs adapters
 * (src/store/plugin-agent-records.ts, src/store/plugin-task-records.ts):
 * strict validation on every read and save, ids guarded, list in file-name
 * order, reads return fresh copies.
 *
 * The fs stores are addressed by directory. Here a directory names the
 * plugin it belongs to: the plugin's data directory is the parent of
 * `agents`/`tasks`, and is either `<core data>/<pluginId>` (core plugins) or
 * `<plugins>/<pluginId>/data` (community plugins). Records are keyed by
 * (user, plugin id, record id) in `plugin_agent_records` and
 * `plugin_task_records`; the paths themselves are never touched.
 *
 * A save validates synchronously (an invalid record throws and changes
 * nothing, as with fs) and is then durable once the queue flushes.
 */
import { cleanStoredErrors } from "@orbitutor/core/saved-errors";
import path from "node:path";
import type pg from "pg";
import { PLUGIN_ID_PATTERN } from "@orbitutor/core/plugins";
import type { PluginAgentRecordStore, PluginTaskRecordStore } from "@orbitutor/core/ports";
import type { PluginTaskRecord } from "@orbitutor/core/plugin-workers";
import { assertPluginAgentId, validatePluginAgentRecord } from "@orbitutor/server/store/plugin-agent-records.ts";
import { safePluginTaskId, serializePluginTaskRecord, validatePluginTaskRecord } from "@orbitutor/server/store/plugin-task-records.ts";
import type { CorePluginDataLocation } from "@orbitutor/server/store/plugin-data-paths.ts";
import type { Stores } from "../active-stores.ts";
import type { AdapterContext, PgAdapterModule } from "./types.ts";

type Kind = "agent" | "task";
const TABLE: Record<Kind, string> = { agent: "plugin_agent_records", task: "plugin_task_records" };
const LEAF: Record<Kind, string> = { agent: "agents", task: "tasks" };

export interface PluginRecordRow {
	plugin_id: string;
	id: string;
	json: string;
}

export interface PluginRecordSnapshot {
	agents: PluginRecordRow[];
	tasks: PluginRecordRow[];
}

/** pluginId → (record id → JSON text). */
type Records = Map<string, Map<string, string>>;

function assertPluginId(id: string): void {
	if (!PLUGIN_ID_PATTERN.test(id)) throw new Error("Invalid plugin id");
}

/** The plugin a fs record directory belongs to (see the module comment). */
export function pluginIdForRecordDirectory(directory: string, kind: Kind): string {
	const resolved = path.resolve(/* turbopackIgnore: true */ directory);
	if (path.basename(resolved) !== LEAF[kind]) throw new Error(`Unsupported plugin ${kind} record directory`);
	const data = path.dirname(resolved);
	const pluginId = path.basename(data) === "data" ? path.basename(path.dirname(data)) : path.basename(data);
	assertPluginId(pluginId);
	return pluginId;
}

/** Sort record ids the way the fs adapters list `<id>.json` file names. */
const fileOrder = (ids: Iterable<string>) => [...ids].sort((a, b) => {
	const x = `${a}.json`, y = `${b}.json`;
	return x < y ? -1 : x > y ? 1 : 0;
});

function group(rows: PluginRecordRow[]): Records {
	const records: Records = new Map();
	for (const row of rows) {
		let plugin = records.get(row.plugin_id);
		if (!plugin) records.set(row.plugin_id, plugin = new Map());
		plugin.set(row.id, row.json);
	}
	return records;
}

async function load(client: pg.PoolClient, userId: string): Promise<PluginRecordSnapshot> {
	const query = (table: string) => client.query<PluginRecordRow>(`SELECT plugin_id, id, json::text AS json FROM ${table} WHERE user_id = $1 ORDER BY plugin_id, id`, [userId]);
	const agents = (await query(TABLE.agent)).rows;
	const tasks = (await query(TABLE.task)).rows;
	return { agents, tasks };
}

export function createPgPluginRecordStores(snapshot: PluginRecordSnapshot, ctx: AdapterContext): Stores["pluginRecordStores"] {
	const { userId, queue } = ctx;
	const all: Record<Kind, Records> = { agent: group(snapshot.agents), task: group(snapshot.tasks) };

	function persist(kind: Kind, pluginId: string, id: string, text: string): void {
		queue.enqueue(async (client) => {
			await client.query(
				`INSERT INTO ${TABLE[kind]} (user_id, plugin_id, id, json) VALUES ($1, $2, $3, $4)
				 ON CONFLICT (user_id, plugin_id, id) DO UPDATE SET json = EXCLUDED.json`,
				[userId, pluginId, id, text],
			);
		});
		let plugin = all[kind].get(pluginId);
		if (!plugin) all[kind].set(pluginId, plugin = new Map());
		plugin.set(id, text);
	}

	function agentStore(pluginId: string): PluginAgentRecordStore {
		const get = (id: string) => {
			assertPluginAgentId(id);
			const text = all.agent.get(pluginId)?.get(id);
			if (text === undefined) return null;
			try { return cleanStoredErrors(validatePluginAgentRecord(JSON.parse(text), id)); }
			catch (error) { throw new Error(`Unable to read plugin agent record ${id}`, { cause: error }); }
		};
		return {
			get,
			list() {
				return fileOrder(all.agent.get(pluginId)?.keys() ?? []).map((id) => get(id)!);
			},
			save(record) {
				assertPluginAgentId(record.id);
				const body = `${JSON.stringify(record, null, "\t")}\n`;
				validatePluginAgentRecord(JSON.parse(body), record.id);
				persist("agent", pluginId, record.id, body);
			},
		};
	}

	function taskStore(pluginId: string): PluginTaskRecordStore {
		const get = (id: string): PluginTaskRecord | null => {
			if (!safePluginTaskId(id)) throw new Error("Invalid plugin task id");
			const text = all.task.get(pluginId)?.get(id);
			if (text === undefined) return null;
			let parsed: unknown;
			try { parsed = JSON.parse(text); } catch { throw new Error(`Corrupt plugin task JSON: ${id}`); }
			return cleanStoredErrors(validatePluginTaskRecord(parsed, id));
		};
		return {
			get,
			list() {
				return fileOrder(all.task.get(pluginId)?.keys() ?? []).map((id) => get(id)!);
			},
			save(record) {
				if (!safePluginTaskId(record.id)) throw new Error("Invalid plugin task id");
				persist("task", pluginId, record.id, serializePluginTaskRecord(record));
			},
		};
	}

	return {
		createPluginAgentRecordStore(directory) {
			return agentStore(pluginIdForRecordDirectory(directory, "agent"));
		},
		createPluginTaskRecordStore(directory) {
			return taskStore(pluginIdForRecordDirectory(directory, "task"));
		},
		readPluginTaskRecord(_rootPluginsDirectory: string, pluginId: string, taskId?: string, requestId?: string, _core?: CorePluginDataLocation) {
			if (taskId !== undefined && !safePluginTaskId(taskId)) throw new Error("Invalid plugin task id");
			if (requestId !== undefined && (typeof requestId !== "string" || !requestId.length)) throw new Error("Invalid plugin task request id");
			if (taskId === undefined && requestId === undefined) throw new Error("A task id or request id is required");
			assertPluginId(pluginId);
			const store = taskStore(pluginId);
			if (taskId !== undefined) {
				const record = store.get(taskId);
				if (record && requestId !== undefined && record.requestId !== requestId) throw new Error("Plugin task/request identity mismatch");
				return record;
			}
			const matching = store.list().filter((record) => record.requestId === requestId);
			if (matching.length > 1) throw new Error("Duplicate plugin task request identity");
			return matching[0] ?? null;
		},
		recoverPluginTaskRecords(_rootPluginsDirectory: string, _core?: CorePluginDataLocation) {
			const errors: Record<string, string> = Object.create(null);
			for (const pluginId of [...all.task.keys()].sort()) {
				try {
					assertPluginId(pluginId);
					const store = taskStore(pluginId);
					// Read/validate the whole package first, as the fs sweep does.
					const records = store.list();
					const requests = new Set<string>();
					for (const record of records) { if (requests.has(record.requestId)) throw new Error("Duplicate plugin task request identity"); requests.add(record.requestId); }
					for (const record of records) {
						if (record.status !== "queued" && record.status !== "running") continue;
						const now = new Date().toISOString();
						store.save({ ...record, status: "interrupted", completedAt: now, updatedAt: now, error: { code: "interrupted", message: "Task interrupted by server restart; no work was replayed" } });
					}
				} catch (error) { errors[pluginId] = error instanceof Error ? error.message : String(error); }
			}
			return { ...errors };
		},
	};
}

export const pgPluginRecordModule: PgAdapterModule<Pick<Stores, "pluginRecordStores">, PluginRecordSnapshot> = {
	load,
	create(snapshot, ctx) {
		return { pluginRecordStores: createPgPluginRecordStores(snapshot, ctx) };
	},
};
