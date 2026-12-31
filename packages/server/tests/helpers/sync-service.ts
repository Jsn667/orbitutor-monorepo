/** A phone for the tests of the sync service: it calls the real routes. Set `LH_DATA_DIR` before the import. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { wireVersion, type ImageBytes, type SyncVersion } from "@orbitutor/core/sync/index";
import { reply } from "./sync-records.ts";

const { GET: getManifest } = await import("#server/routes/sync/manifest.ts");
const { GET: getLesson, POST: postLesson } = await import("#server/routes/sync/lessons/[family].ts");
const { GET: getPicture, PUT: putPicture } = await import("#server/routes/sync/images/[sha256].ts");
const shared = {
	graph: await import("#server/routes/sync/graph.ts"),
	organization: await import("#server/routes/sync/organization.ts"),
	practice: await import("#server/routes/sync/practice.ts"),
};
const { stores } = await import("#server/server/stores.ts");

export const PHONE = "dev_phoneAAAAAAAA";
export const OTHER_PHONE = "dev_phoneBBBBBBBB";
export const L = "chat_mv27rrra_feff23b6";
export const P = "chat_mv27rrrb_feff23b7";
const HOST = "http://127.0.0.1";

export interface Answer {
	status: number;
	// The tests read one field of a known answer.
	// biome-ignore lint/suspicious/noExplicitAny: see above
	json: any;
	bytes: Uint8Array;
	type: string | null;
}
async function read(response: Response): Promise<Answer> {
	const bytes = new Uint8Array(await response.arrayBuffer());
	const type = response.headers.get("content-type");
	return { status: response.status, json: type?.includes("json") ? JSON.parse(new TextDecoder().decode(bytes)) : null, bytes, type };
}
/** `null` sends no device id. */
type Device = string | null;
const headers = (device: Device): Record<string, string> => (device === null ? {} : { "x-orbitutor-sync-device": device });
const at = <T extends object>(value: T) => ({ params: Promise.resolve(value) });

export const manifest = async (after?: string, device: Device = PHONE): Promise<Answer> =>
	read(await getManifest(new Request(`${HOST}/api/sync/manifest${after === undefined ? "" : `?after=${encodeURIComponent(after)}`}`, { headers: headers(device) })));
/** A text or bytes go as they are. */
export const post = async (family: string, body: unknown, device: Device = PHONE, extra: Record<string, string> = {}): Promise<Answer> =>
	read(await postLesson(new Request(`${HOST}/api/sync/lessons/x`, { method: "POST", headers: { ...headers(device), ...extra }, body: typeof body === "string" || body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body) }), at({ family })));
export const get = async (family: string, version?: string, device: Device = PHONE): Promise<Answer> =>
	read(await getLesson(new Request(`${HOST}/api/sync/lessons/x${version === undefined ? "" : `?version=${version}`}`, { headers: headers(device) }), at({ family })));
export const putImage = async (sha256: string, bytes: Uint8Array, device: Device = PHONE): Promise<Answer> =>
	read(await putPicture(new Request(`${HOST}/api/sync/images/x`, { method: "PUT", headers: headers(device), body: bytes as BodyInit }), at({ sha256 })));
export const getImage = async (sha256: string, family: string, device: Device = PHONE): Promise<Answer> =>
	read(await getPicture(new Request(`${HOST}/api/sync/images/x?family=${encodeURIComponent(family)}`, { headers: headers(device) }), at({ sha256 })));

/** The routes for what all lessons share. */
export type Shared = keyof typeof shared;
export const getShared = async (name: Shared, device: Device = PHONE): Promise<Answer> => read(await shared[name].GET(new Request(`${HOST}/api/sync/${name}`, { headers: headers(device) })));
export const postShared = async (name: "graph" | "organization", body: unknown, device: Device = PHONE): Promise<Answer> =>
	read(await shared[name].POST(new Request(`${HOST}/api/sync/${name}`, { method: "POST", headers: headers(device), body: typeof body === "string" || body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body) })));

/** The body of a phone, with one version as it travels. */
export const body = (version: SyncVersion | null, deletes: object[] = [], extra: object = {}): object => ({ versions: version ? [wireVersion(version, "phone", new Map<string, ImageBytes>())] : [], deletes, ...extra });
export const record = (id: string, messageIds: string[], mode: "delete-nodes" | "preserve-graph" = "delete-nodes", family = L): object => ({ id, family, messageIds, mode, cancelled: false });

export const familyOf = (id = L) => {
	const saved = stores.syncStore.readFamily(id);
	if (saved.state !== "ok") throw new Error(`the family is ${saved.state}`);
	return saved.family;
};

/** All files of the data folder with their text, without the numbers of the received data and the one line of the first practice start. */
export function diskOf(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of fs.readdirSync(root, { recursive: true }) as string[]) {
		const file = path.join(root, name);
		if (!fs.statSync(file).isFile() || path.basename(name) === "received.json") continue;
		if (path.basename(name) === "reviews.jsonl" && fs.readFileSync(file, "utf8").trim().split("\n").length === 1) continue;
		out[name] = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
	}
	return out;
}
/** A message that teaches a step, at a time in the past. */
export const teach = (id: string, stepId: string, timestamp: number): LhMessage => ({ ...reply(id, [{ type: "text", text: `About ${stepId}` }, { type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId: stepId } }]), timestamp }) as LhMessage;

/** A small good PNG. Each number gives another picture. */
export function png(size: number): { id: string; bytes: Uint8Array; data: string } {
	const bytes = Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), Buffer.alloc(size, 7)]);
	return { id: createHash("sha256").update(bytes).digest("hex"), bytes: new Uint8Array(bytes), data: bytes.toString("base64") };
}
export function wipe(root: string): void {
	for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), { recursive: true, force: true });
	(globalThis as { __lhSyncRequests?: Map<string, number[]> }).__lhSyncRequests?.clear();
	delete (globalThis as Record<string, unknown>).__lhSyncOldResults;
}
