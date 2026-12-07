/**
 * The graph family's singletons on Postgres: `graph_meta(user_id, key, json)`
 * with the keys
 *   'format'               the format stamp {version} (src/store/graph-format.ts)
 *   'render_settings'      the graph render settings (src/store/render-settings.ts)
 *   'source_organization'  the source folders (src/store/source-organization.ts)
 *
 * Same rules as the fs adapters: reads come from the in-memory snapshot
 * loaded once per user, the first graph-family write stamps the format
 * (lazy v1), and a stamp newer than this build makes graph-family reads throw.
 * Every write updates the snapshot and enqueues one ordered PgWrite.
 */
import type pg from "pg";
import { CURRENT_GRAPH_FORMAT_VERSION } from "@orbitutor/core/contracts/graph";
import { sanitizeRenderSettings, type GraphRenderSettings } from "@orbitutor/core/render-settings";
import { emptySourceOrganization, parseSourceOrganization } from "@orbitutor/core/source-organization";
import { emit } from "@orbitutor/core/events";
import type { Stores } from "../../server/hosted/active-stores.ts";
import type { AdapterContext, PgAdapterModule, WriteQueue } from "./types.ts";

export const GRAPH_META_KEYS = {
	format: "format",
	renderSettings: "render_settings",
	sourceOrganization: "source_organization",
} as const;

/** The stamped version, or null (no stamp, or a stamp without an integer version: lazy v1). */
function versionOf(json: string | undefined): number | null {
	if (json === undefined) return null;
	try {
		const parsed = JSON.parse(json) as { version?: unknown } | null;
		return parsed && typeof parsed.version === "number" && Number.isInteger(parsed.version) ? parsed.version : null;
	} catch {
		return null;
	}
}

/** Read one graph_meta row as text (the JSON exactly as stored). */
export async function loadGraphMetaRow(client: pg.PoolClient, userId: string, key: string): Promise<string | undefined> {
	const { rows } = await client.query<{ json: string }>("SELECT json::text AS json FROM graph_meta WHERE user_id = $1 AND key = $2", [userId, key]);
	return rows[0]?.json;
}

/** Enqueue an upsert of one graph_meta row. */
export function enqueueGraphMetaWrite(queue: WriteQueue, userId: string, key: string, json: string): void {
	queue.enqueue(async (client) => {
		await client.query(
			"INSERT INTO graph_meta (user_id, key, json) VALUES ($1, $2, $3::json) ON CONFLICT (user_id, key) DO UPDATE SET json = excluded.json",
			[userId, key, json],
		);
	});
}

/** The format stamp of one user's graph family: the read guard, the lazy
 *  write-side stamp and the stamp itself. graph.ts and this module both ask
 *  for it with the AdapterContext of one load (the loader passes every
 *  module the same object) and share one instance, so a stamp written
 *  through either is seen by both. */
export interface GraphFormat {
	/** Throws when the data was stamped by a newer build. */
	assert(): void;
	/** Stamp the current version on the first write (no-op once stamped). */
	ensure(): void;
	/** The stamp as format.json would hold it (parsed), or null when absent
	 *  or unreadable (the fs adapter's reading). */
	read(): unknown;
}

const formats = new WeakMap<AdapterContext, GraphFormat>();

export function createGraphFormat(stampJson: string | undefined, ctx: AdapterContext): GraphFormat {
	const shared = formats.get(ctx);
	if (shared) return shared;
	let text = stampJson;
	let version = versionOf(text);
	const format: GraphFormat = {
		assert() {
			if (version !== null && version > CURRENT_GRAPH_FORMAT_VERSION) {
				throw new Error(
					`Graph data is stamped with format version ${version}, but this build understands only ${CURRENT_GRAPH_FORMAT_VERSION}. ` +
						"The app is older than its data — upgrade the app before touching the knowledge map.",
				);
			}
		},
		ensure() {
			if (version !== null) return;
			version = CURRENT_GRAPH_FORMAT_VERSION;
			const json = JSON.stringify({ version: CURRENT_GRAPH_FORMAT_VERSION });
			text = json;
			ctx.queue.enqueue(async (client) => {
				await client.query("INSERT INTO graph_meta (user_id, key, json) VALUES ($1, $2, $3::json) ON CONFLICT (user_id, key) DO NOTHING", [
					ctx.userId,
					GRAPH_META_KEYS.format,
					json,
				]);
			});
		},
		read() {
			if (text === undefined) return null;
			try {
				return JSON.parse(text) as unknown;
			} catch {
				return null;
			}
		},
	};
	formats.set(ctx, format);
	return format;
}

export interface GraphMetaSnapshot {
	/** Each row's JSON text, by key (absent key = no row). */
	format?: string;
	renderSettings?: string;
	sourceOrganization?: string;
}

export type GraphMetaStores = Pick<Stores, "graphFormatStore" | "renderSettingsStore" | "sourceOrganizationStore">;

export const pgGraphMetaModule: PgAdapterModule<GraphMetaStores, GraphMetaSnapshot> = {
	async load(client, userId) {
		const { rows } = await client.query<{ key: string; json: string }>("SELECT key, json::text AS json FROM graph_meta WHERE user_id = $1", [userId]);
		const byKey = new Map(rows.map((row) => [row.key, row.json]));
		return {
			format: byKey.get(GRAPH_META_KEYS.format),
			renderSettings: byKey.get(GRAPH_META_KEYS.renderSettings),
			sourceOrganization: byKey.get(GRAPH_META_KEYS.sourceOrganization),
		};
	},

	create(snapshot, ctx) {
		const format = createGraphFormat(snapshot.format, ctx);
		let renderSettings = snapshot.renderSettings;
		let sourceOrganization = snapshot.sourceOrganization;

		function readRenderSettings(): GraphRenderSettings | null {
			format.assert();
			if (renderSettings === undefined) return null;
			try {
				return sanitizeRenderSettings(JSON.parse(renderSettings));
			} catch {
				return null;
			}
		}

		function writeRenderSettings(raw: unknown): GraphRenderSettings {
			const settings = sanitizeRenderSettings(raw);
			format.ensure();
			renderSettings = JSON.stringify(settings);
			enqueueGraphMetaWrite(ctx.queue, ctx.userId, GRAPH_META_KEYS.renderSettings, renderSettings);
			return settings;
		}

		return {
			graphFormatStore: { assertGraphFormat: () => format.assert(), readGraphFormat: () => format.read() },
			renderSettingsStore: { readRenderSettings, writeRenderSettings },
			sourceOrganizationStore: {
				read() {
					format.assert();
					if (sourceOrganization === undefined) return emptySourceOrganization();
					return parseSourceOrganization(JSON.parse(sourceOrganization));
				},
				write(state) {
					format.assert();
					const valid = parseSourceOrganization(state);
					format.ensure();
					sourceOrganization = JSON.stringify(valid);
					enqueueGraphMetaWrite(ctx.queue, ctx.userId, GRAPH_META_KEYS.sourceOrganization, sourceOrganization);
					emit("sources-changed", {});
				},
			},
		};
	},
};
