/**
 * Setting up a signed-in test user through the public API: connect the
 * fake model as their BYOK endpoint, and seed recognisable data that the
 * isolation suite then tries to reach as the other user.
 */
import crypto from "node:crypto";
import { expect } from "@playwright/test";
import type { ForeignIds } from "../isolation/route-cases.ts";
import type { ApiClient } from "./http-client.ts";

/** A key that looks real and is unique per user, so a leak is detectable. */
export function fakeByokKey(label: string): string {
	return `sk-e2e-${label}-${crypto.randomBytes(24).toString("hex")}`;
}

/** Connect the fake model as the user's custom endpoint (same calls the
 * desktop settings page makes), with an API key, and fill the 3 slots. */
export async function connectFakeModel(client: ApiClient, baseUrl: string, key: string) {
	const get = await client.request("/api/custom-provider");
	expect(get.status, await get.clone().text()).toBe(200);
	const connect = await client.json("/api/custom-provider", {
		method: "POST",
		headers: { "if-match": get.headers.get("etag") ?? "" },
		json: { baseUrl, authMode: "apiKey", key },
	});
	expect(connect.status, JSON.stringify(connect.body)).toBe(200);
	const slot = (id: string) => ({ model: { provider: "custom", id } });
	const models = await client.json("/api/settings/models", { method: "PUT", json: { strong: slot("fake-strong"), cheap: slot("fake-cheap"), vision: slot("fake-cheap") } });
	expect(models.status, JSON.stringify(models.body)).toBe(200);
}

export interface Seeded {
	ids: ForeignIds;
	/** Strings that appear only in this user's data. */
	markers: string[];
	key: string;
}

/** Seed recognisable data for a user. Ids the public API cannot create
 * without a full agent turn (image snapshot, job, graph node, source
 * folder, upload, side thread) are filled from the user's own listings when
 * present, else with random well-formed ids; the matrix still asserts
 * 403/404 and no leak for those, but a hit on real data is stronger. */
export async function seedUser(client: ApiClient, label: string, modelBaseUrl: string): Promise<Seeded> {
	const marker = `MARKER-${label}-${crypto.randomBytes(6).toString("hex")}`;
	const key = fakeByokKey(label);
	await connectFakeModel(client, modelBaseUrl, key);
	const put = await client.json("/api/keys/OPENAI_API_KEY", { method: "PUT", json: { value: key } });
	expect(put.status, JSON.stringify(put.body)).toBe(200);

	const chat = await client.json<{ id: string }>("/api/chats", { method: "POST", json: { title: `${marker} chat` } });
	expect(chat.status).toBe(200);
	const practice = await client.json<{ id: string }>("/api/chats", { method: "POST", json: { title: `${marker} practice`, kind: "practice" } });
	expect(practice.status).toBe(200);
	const theme = await client.json<{ theme: { id: string } }>("/api/themes", {
		method: "POST",
		json: {
			name: `${marker} theme`.slice(0, 48),
			mode: "dark",
			colors: { background: "#0f1419", surface: "#14191f", border: "#253340", text: "#e6e1cf", textMuted: "#5c6773", accent: "#ffb454", bold: "#ffb454", italic: "#95e6cb", code: "#e6b673", error: "#f07178", success: "#aad94c", warning: "#ffb454" },
		},
	});
	expect(theme.status, JSON.stringify(theme.body)).toBe(201);
	const prompt = await client.json("/api/settings/prompts/teacher", { method: "PUT", json: { text: `${marker} prompt override` } });
	expect(prompt.status).toBeLessThan(500);

	const rnd = () => crypto.randomBytes(8).toString("hex");
	return {
		ids: {
			chatId: chat.body.id,
			practiceChatId: practice.body.id,
			threadId: `t${rnd()}`,
			snapshotId: rnd(),
			jobId: `job_${rnd()}`,
			nodeId: `n_${rnd()}`,
			folderId: `f_${rnd()}`,
			themeId: theme.body.theme.id,
			uploadId: `u_${rnd()}`,
			pluginId: "flashcards",
		},
		markers: [marker, key],
		key,
	};
}

/** What the user can see of their own data; compared before/after another
 * user's request to prove that request changed nothing. */
export async function userState(client: ApiClient, ids: ForeignIds): Promise<string> {
	const paths = ["/api/chats", `/api/chats/${ids.chatId}`, `/api/chats/${ids.practiceChatId}`, "/api/graph", "/api/graph/sources", "/api/settings", "/api/settings/prompts", "/api/keys", "/api/themes", "/api/custom-provider", "/api/plugins"];
	const parts: string[] = [];
	for (const p of paths) {
		const res = await client.request(p);
		parts.push(`${p} ${res.status} ${await res.text()}`);
	}
	return parts.join("\n");
}

/** Throw if any marker appears in the text. */
export function expectNoMarkers(text: string, markers: string[], context: string) {
	for (const m of markers) expect(text.includes(m), `${context}: leaked "${m.slice(0, 24)}…"`).toBe(false);
}
