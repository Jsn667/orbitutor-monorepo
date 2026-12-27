/**
 * JobStore — the hosted Postgres adapter (WS2a). Same semantics and events as
 * the fs adapter (src/store/jobs.ts). Each job is kept in memory as its JSON
 * text (reads parse a fresh copy) and persisted whole into `jobs.record`
 * (type json, kept verbatim) through the user's ordered write queue.
 */
import type pg from "pg";
import { emit } from "@orbitutor/core/events";
import type { JobStore } from "@orbitutor/core/ports";
import type { JobRecord } from "@orbitutor/core/contracts";
import type { Stores } from "../active-stores.ts";
import type { AdapterContext, PgAdapterModule } from "./types.ts";
import { cleanStoredErrors } from "@orbitutor/core/saved-errors";

export interface JobRow {
	id: string;
	record: string;
}

export interface JobSnapshot {
	rows: JobRow[];
}

const isoOrNull = (value: unknown): string | null => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null);

/** The queue write that persists one job's text (exported for import tooling and tests). */
export function jobUpsert(userId: string, text: string): (client: pg.PoolClient) => Promise<void> {
	const record = JSON.parse(text) as JobRecord;
	const values = [userId, record.id, record.chatId, record.toolCallId, record.kind, text, isoOrNull(record.createdAt), isoOrNull(record.updatedAt)];
	return async (client) => {
		await client.query(
			`INSERT INTO jobs (user_id, id, chat_id, tool_call_id, kind, record, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			 ON CONFLICT (user_id, id) DO UPDATE SET record = EXCLUDED.record, updated_at = EXCLUDED.updated_at`,
			values,
		);
	};
}

async function load(client: pg.PoolClient, userId: string): Promise<JobSnapshot> {
	const { rows } = await client.query<JobRow>("SELECT id, record::text AS record FROM jobs WHERE user_id = $1 ORDER BY id", [userId]);
	return { rows };
}

export function createPgJobStore(snapshot: JobSnapshot, ctx: AdapterContext): JobStore {
	const { userId, queue } = ctx;
	const texts = new Map(snapshot.rows.map((row) => [row.id, row.record]));

	function writeJob(record: JobRecord): void {
		const text = JSON.stringify(record);
		queue.enqueue(jobUpsert(userId, text));
		texts.set(record.id, text);
	}

	function getJob(id: string): JobRecord | null {
		const text = texts.get(id);
		return text === undefined ? null : cleanStoredErrors(JSON.parse(text) as JobRecord);
	}

	function listJobs(chatId: string): JobRecord[] {
		return [...texts.keys()].sort()
			.map(getJob)
			.filter((j): j is JobRecord => j !== null && j.chatId === chatId)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	return {
		createJob(init) {
			const now = new Date().toISOString();
			const record: JobRecord = {
				id: `job_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
				kind: init.kind,
				chatId: init.chatId,
				toolCallId: init.toolCallId,
				...(init.input !== undefined ? { input: init.input } : {}),
				status: "running",
				activity: init.activity ?? "starting",
				createdAt: now,
				updatedAt: now,
				...(init.plugin ? { plugin: init.plugin } : {}),
			};
			writeJob(record);
			emit("jobs-changed", { chatId: init.chatId });
			return record;
		},
		getJob,
		updateJob(id, patch) {
			const record = getJob(id);
			if (!record) return null;
			const next: JobRecord = { ...record, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
			writeJob(next);
			emit("jobs-changed", { chatId: next.chatId });
			return next;
		},
		listJobs,
		findJobByToolCallId(chatId, toolCallId) {
			return listJobs(chatId).find((j) => j.toolCallId === toolCallId) ?? null;
		},
		deleteJobsForChat(chatId) {
			const ids = listJobs(chatId).map((job) => job.id);
			if (ids.length === 0) return 0;
			queue.enqueue(async (client) => {
				await client.query("DELETE FROM jobs WHERE user_id = $1 AND id = ANY($2::text[])", [userId, ids]);
			});
			for (const id of ids) texts.delete(id);
			emit("jobs-changed", { chatId });
			return ids.length;
		},
	};
}

export const pgJobModule: PgAdapterModule<Pick<Stores, "jobStore">, JobSnapshot> = {
	load,
	create(snapshot, ctx) {
		return { jobStore: createPgJobStore(snapshot, ctx) };
	},
};
