/** Small records for the sync tests, with all fields that the apps save. */
import fs from "node:fs";
import path from "node:path";
import type { ChatRecord, SideChatThread } from "@orbitutor/core/contracts";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { DeviceKind, SyncClock, SyncVersion } from "@orbitutor/core/sync/types";
import { replyOf } from "./sync-world.ts";

export const NOW = Date.UTC(2026, 11, 20, 12);
export const DAY_MS = 24 * 60 * 60 * 1000;
export const iso = (at: number): string => new Date(at).toISOString();
export const clock = (device: DeviceKind = "computer", now = NOW): SyncClock => ({ now, device });

export const user = (id: string, extra: object = {}): LhMessage => ({ id, role: "user", content: `text ${id}`, timestamp: NOW - 1000, ...extra }) as LhMessage;
export const reply = (id: string, content: unknown[] = [{ type: "text", text: `text ${id}` }], stopReason = "stop"): LhMessage => replyOf(user(id), content, stopReason);
export const failed = (id: string): LhMessage => reply(id, [], "error");
export const call = (id: string, name: string, args: object = {}) => ({ type: "toolCall", id, name, arguments: args });
export const result = (id: string, toolCallId: string, toolName: string, text: string, extra: object = {}): LhMessage =>
	({ id, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError: false, timestamp: NOW - 1000, ...extra }) as LhMessage;
export const custom = (id: string, customType: string, content: string, details: unknown = {}): LhMessage =>
	({ id, role: "custom", customType, content, display: true, details, timestamp: NOW - 1000 }) as unknown as LhMessage;
export const summary = (id: string): LhMessage => custom(id, "compaction", `summary ${id}`, { at: 1, firstKeptMessageId: "x", model: "m", tokensBefore: 1 });

export const version = (messages: LhMessage[], extra: Partial<SyncVersion> = {}): SyncVersion => ({
	messages,
	name: { value: "Lesson", change: 0, by: "computer" },
	folder: { value: null, change: 0, by: "computer" },
	createdAt: iso(NOW - DAY_MS),
	updatedAt: iso(NOW - 1000),
	turns: [],
	extractions: [],
	sideChats: [],
	...extra,
});
export const thread = (id: string, messageId: string, texts: string[], extra: object = {}): SideChatThread => ({
	id,
	anchor: { messageId, partId: `${messageId}-t0`, blockIndex: 0, blockText: "block" },
	open: true,
	createdAt: iso(NOW - 1000),
	messages: texts.map((text) => ({ id: text, role: "user" as const, text, at: iso(NOW - 1000) })),
	...extra,
});
export const turn = (id: string, messageId: string) => ({ id, messageId, at: iso(NOW - 1000), model: "test", steps: [] });
const stage = { inputTokens: 1, outputTokens: 1 };
export const extraction = (startedAt: number) => ({ startedAt, at: iso(startedAt), durationMs: 1, stages: { extractor: stage, auditor: stage } }) as unknown as SyncVersion["extractions"][number];

export const idsOf = (v: Pick<SyncVersion, "messages"> | undefined): string => v?.messages.map((m) => m.id).join(" ") ?? "none";
/** What arrives on the other device: JSON has no `undefined`. */
export const sent = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const GOLDEN = path.join(import.meta.dirname, "../fixtures/golden-data");
export const goldenLessons = (): ChatRecord[] => fs.readdirSync(path.join(GOLDEN, "chats")).map((file) => JSON.parse(fs.readFileSync(path.join(GOLDEN, "chats", file), "utf8")) as ChatRecord);
export const goldenLines = <T>(file: string): T[] =>
	fs
		.readFileSync(path.join(GOLDEN, "graph", `${file}.jsonl`), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as T);
