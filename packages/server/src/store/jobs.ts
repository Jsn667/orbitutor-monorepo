/**
 * JobStore — the fs JSON adapter: one file per background sub-agent job in
 * data/jobs/ (contracts.ts "THE ASYNC PROTOCOL"). Keyed by toolCallId for
 * dedup: the chat-handler spawn hook never creates two jobs for the same
 * tool part. Implements core/ports.ts JobStore. Idioms: sync fs, id-guarded
 * filenames, JSON with tab indentation. Writes are small and rare (activity
 * line updates); read-modify-write sections contain no awaits. Plugin-linked
 * jobs require atomic replacement before linkage is acknowledged. Native jobs
 * retain the Windows held-file compatibility fallback (owner integration q22).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "#server/config.ts";
import { emit } from "@orbitutor/core/events";
import type { JobStore } from "@orbitutor/core/ports";
import type { CreateJobInit, JobPatch } from "@orbitutor/core/ports";
import type { JobRecord } from "@orbitutor/core/contracts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { cleanStoredErrors } from "@orbitutor/core/saved-errors";

/** Background jobs (data/jobs). Not in config.ts PATHS (orchestrator-owned). */
const JOBS_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "jobs");

function jobFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid job id: ${id}`);
	return path.join(/* turbopackIgnore: true */ JOBS_DIR, `${id}.json`);
}

/** All jobs, only while `readJobsOnce` runs. */
let known: Map<string, JobRecord> | null = null;

/** For a delete of many lessons: `work` reads the folder of the jobs one time. It has no `await`. */
export function readJobsOnce<T>(work: () => T): T {
	if (known) return work();
	try {
		known = readJobs();
		return work();
	} finally {
		known = null;
	}
}
function readJobs(): Map<string, JobRecord> {
	if (known) return known;
	const out = new Map<string, JobRecord>();
	let names: string[];
	try {
		names = fs.readdirSync(/* turbopackIgnore: true */ JOBS_DIR);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return out;
		throw error;
	}
	for (const name of names) {
		const job = name.endsWith(".json") ? getJob(name.slice(0, -5)) : null;
		if (job) out.set(job.id, job);
	}
	return out;
}

/** Use the shared retry/cleanup law, but never truncate a plugin-linked job.
 * Metadata also makes a builtin job strict: accepted plugin linkage must stay
 * readable even when its worker is native. A malformed/missing plugin identity
 * cannot grant plugin-kind jobs permission to fall back in place. */
function writeJob(record: JobRecord): void {
	const strict = record.kind === "plugin" || record.plugin !== undefined;
	writeFileAtomicSync(jobFile(record.id), JSON.stringify(record, null, "\t"), {
		allowInPlaceFallback: !strict,
		...(strict ? { mode: 0o600 } : {}),
	});
	known?.set(record.id, record);
	if (strict && process.platform !== "win32") {
		const directory = fs.openSync(JOBS_DIR, "r");
		try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
	}
}

/** Writes announce on the events channel AFTER the write lands (the
 *  notify-after-write law, beginTurn precedent) — jobs-changed is what
 *  retires the view's interval poll (push S4, 2026-10-02): dispatch cards,
 *  progress lines, settles, and aborts all surface as one fetch. */
function createJob(init: CreateJobInit): JobRecord {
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
	fs.mkdirSync(JOBS_DIR, { recursive: true });
	writeJob(record);
	emit("jobs-changed", { chatId: init.chatId });
	return record;
}

function getJob(id: string): JobRecord | null {
	try {
		return cleanStoredErrors(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ jobFile(id), "utf-8")) as JobRecord);
	} catch {
		return null;
	}
}

/** Merge a partial patch into the record (identity fields are immutable).
 *  An explicit patch.updatedAt is honored (tests pin deterministic order);
 *  otherwise the merge bumps it to now. */
function updateJob(id: string, patch: JobPatch): JobRecord | null {
	const record = getJob(id);
	if (!record) return null;
	const next: JobRecord = { ...record, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
	writeJob(next);
	// EVERY write, not just status flips: progress-line updates must reach
	// the dispatch cards (the view debounces the fetch bursts). A missing id
	// wrote nothing and stays silent.
	emit("jobs-changed", { chatId: next.chatId });
	return next;
}

/** All jobs for a chat, newest activity first. */
function listJobs(chatId: string): JobRecord[] {
	try {
		return [...readJobs().values()]
			.filter((job) => job.chatId === chatId)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** The job fulfilling a given tool part, if any (spawn-hook dedup). */
function findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null {
	return listJobs(chatId).find((j) => j.toolCallId === toolCallId) ?? null;
}

/** Delete every job record file for a chat (session-deletion wave 6) —
 *  running or finished, they are the chat's records and die with it.
 *  Returns how many files were removed. The deletion route refuses while
 *  jobs are still running, so every record here is terminal. */
function deleteJobsForChat(chatId: string): number {
	let removed = 0;
	for (const job of listJobs(chatId)) {
		try {
			fs.unlinkSync(jobFile(job.id));
			known?.delete(job.id);
			removeLeftoverTemps(jobFile(job.id));
			removed++;
		} catch {
			/* already gone — the count is best-effort truth */
		}
	}
	// Only when something actually died — a zero-file delete wrote nothing
	// (the endTurn present-entry law).
	if (removed > 0) emit("jobs-changed", { chatId });
	return removed;
}

// ─── For the store of the families (sync-records.ts) ─────────────────────────

/** The ids of the jobs of some lessons, by the id of the lesson. One read of the folder. */
export function jobIdsOf(chatIds: ReadonlySet<string>): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const { id, chatId } of readJobs().values()) if (chatIds.has(chatId)) out.set(chatId, [...(out.get(chatId) ?? []), id]);
	return out;
}

/** Gives jobs to another lesson record: a version of a lesson can get another
 *  record id, and a lesson can go to the Trash. The plan has the ids of the
 *  jobs, so a second run after a stop changes nothing more. */
export function moveJobs(plan: Readonly<Record<string, string>>): void {
	const touched = new Set<string>();
	for (const [id, chatId] of Object.entries(plan)) {
		const job = getJob(id);
		if (!job || job.chatId === chatId) continue;
		writeJob({ ...job, chatId });
		touched.add(job.chatId).add(chatId);
	}
	for (const chatId of touched) emit("jobs-changed", { chatId });
}

export const jobStore: JobStore = {
	createJob,
	getJob,
	updateJob,
	listJobs,
	findJobByToolCallId,
	deleteJobsForChat,
};
