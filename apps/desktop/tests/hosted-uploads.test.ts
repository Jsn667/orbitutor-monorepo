/**
 * Hosted uploads (web app WS6): presign → PUT → finalize against a real
 * Postgres (RLS as the app role) and the filesystem blob driver. Happy path,
 * refusals (oversized, wrong type, magic bytes, hash mismatch, another
 * user's upload), the PDF reaching the pdf tools from the scratch dir, and
 * the hosted notes import by upload id.
 *
 * The upload handlers run inside runAsUser; the notes import goes through
 * its route (withUser) with a real signed-in session (helpers/hosted-session.ts).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";
import { tinyPdf as tinyPdfPages } from "@orbitutor/server/testing/helpers/tiny-pdf.ts";

const tinyPdf = (text: string) => tinyPdfPages([{ runs: [{ text, x: 72, y: 700 }] }]);

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-uploads-")));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.ORBITUTOR_BLOB_DIR = path.join(directory, "blobs");
process.env.ORBITUTOR_SCRATCH_DIR = path.join(directory, "scratch");
delete process.env.R2_ENDPOINT;
delete process.env.BETTER_AUTH_URL;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { configureUploadsPool, handleFinalize, handlePresign } = await import("../src/server/hosted/uploads.ts");
const { handleFsUpload } = await import("../src/server/hosted/uploads-fs.ts");
const { blobStore, configureBlobStore } = await import("../src/server/hosted/blobs.ts");
const { materializeReferencedUploads, userScratchDir } = await import("../src/server/hosted/scratch.ts");
const { runAsUser } = await import("../src/server/hosted/user-context.ts");
const { registerUserData, unregisterUserData } = await import("../src/server/hosted/user-data.ts");
const { desktopStores } = await import("../src/server/hosted/active-stores.ts");
const { setFileAccessPolicy } = await import("@orbitutor/server/agent/tools/file-access.ts");
const { resolveSourcePath } = await import("@orbitutor/server/agent/tools/fs-shared.ts");
const { fileAccessPolicy } = await import("@orbitutor/server/server/file-access.ts");
const { pdfExtract, pdfInfo } = await import("@orbitutor/server/agent/subagents/pdf-ops.ts");
// Imported before hosted mode turns on: the server barrel's boot reads settings.
const { POST } = await import("../app/api/graph/import/route.ts");
const { extraction } = await import("@orbitutor/server/server/index.ts");
const { configureUserDataLoader } = await import("../src/server/hosted/user-data.ts");
const { configureOwnershipForTests } = await import("../src/server/hosted/ownership.ts");
const { USER_A, USER_B } = await import("../e2e/stack/mock-oidc.ts");
const { startHostedSessions } = await import("./helpers/hosted-session.ts");
type HostedSessions = Awaited<ReturnType<typeof startHostedSessions>>;

let db: TestDb;
const ctx = (userId: string) => ({ userId, sessionId: `s-${userId}`, epoch: 1 });
const as = <T>(userId: string, fn: () => T) => runAsUser(ctx(userId), fn);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

before(async () => {
	db = await startTestDb();
	await db.createUser("user-a");
	await db.createUser("user-b");
	configureUploadsPool(db.appPool);
	process.env.ORBITUTOR_HOSTED = "1";
	setFileAccessPolicy(fileAccessPolicy);
});
afterEach(() => { unregisterUserData("user-a"); unregisterUserData("user-b"); });
after(async () => {
	configureUploadsPool(undefined);
	configureBlobStore(undefined);
	delete process.env.ORBITUTOR_HOSTED;
	await db?.stop();
	fs.rmSync(directory, { recursive: true, force: true });
});

function load(userId: string) {
	const scratchDir = userScratchDir(userId);
	fs.mkdirSync(scratchDir, { recursive: true });
	registerUserData(userId, { stores: desktopStores, scratchDir, flush: async () => {}, dispose: async () => {} });
	return scratchDir;
}

const post = (url: string, body: unknown) => new Request(`http://localhost:3000${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function presign(userId: string, body: Record<string, unknown>) {
	const response = await as(userId, () => handlePresign(post("/api/uploads/presign", body)));
	return { status: response.status, body: await response.json() as { uploadId: string; url: string; key: string; headers: Record<string, string>; error?: string } };
}
async function put(url: string, bytes: Uint8Array, contentType: string) {
	return handleFsUpload(new Request(url, { method: "PUT", body: new Uint8Array(bytes), headers: { "content-type": contentType } }));
}
async function finalize(userId: string, uploadId: string) {
	const response = await as(userId, () => handleFinalize(post("/api/uploads/finalize", { uploadId })));
	return { status: response.status, body: await response.json() as Record<string, unknown> };
}
/** presign → PUT → finalize; returns the finalize response. */
async function upload(userId: string, name: string, bytes: Uint8Array, mime: string, options: { sha256?: string; body?: Uint8Array } = {}) {
	const signed = await presign(userId, { name, size: bytes.byteLength, mime, sha256: options.sha256 ?? sha(bytes) });
	assert.equal(signed.status, 200, JSON.stringify(signed.body));
	assert.equal((await put(signed.body.url, options.body ?? bytes, signed.body.headers["content-type"]!)).status, 200);
	return { signed: signed.body, ...(await finalize(userId, signed.body.uploadId)) };
}

describe("presign and finalize", () => {
	it("uploads a PDF: row ready, object under u/<id>/uploads/, file in scratch, path ~/uploads/…", async () => {
		const scratchDir = load("user-a");
		const pdf = tinyPdf("Eigenvalues scale eigenvectors");
		const { signed, status, body } = await upload("user-a", "notes.pdf", pdf, "application/pdf");
		assert.equal(status, 200, JSON.stringify(body));
		assert.match(signed.uploadId, /^u_[0-9a-f]{32}$/);
		assert.equal(signed.key, `u/user-a/uploads/${signed.uploadId}/notes.pdf`);
		assert.equal(new URL(signed.url).origin, "http://localhost:3000");
		assert.deepEqual(body, { uploadId: signed.uploadId, name: "notes.pdf", mime: "application/pdf", size: pdf.byteLength, sha256: sha(pdf), path: `~/uploads/${signed.uploadId}/notes.pdf` });
		const rows = await db.asUser("user-a", (c) => c.query("SELECT status, sha256, r2_key FROM uploads WHERE id = $1", [signed.uploadId]));
		assert.deepEqual(rows.rows, [{ status: "ready", sha256: sha(pdf), r2_key: signed.key }]);
		assert.deepEqual(fs.readFileSync(path.join(scratchDir, "uploads", signed.uploadId, "notes.pdf")), Buffer.from(pdf));

		// The pdf tools open it through the hosted file scope.
		const resolved = as("user-a", () => resolveSourcePath(body.path as string));
		assert.equal((await pdfInfo(resolved)).page_count, 1);
		assert.match(await pdfExtract(resolved, "all"), /Eigenvalues scale eigenvectors/);

		// Another machine (no scratch copy) materializes it from storage.
		fs.rmSync(scratchDir, { recursive: true, force: true });
		load("user-a");
		const files = await materializeReferencedUploads("user-a", `Read \`${body.path as string}\` please`);
		assert.equal(files.length, 1);
		assert.match(await pdfExtract(as("user-a", () => resolveSourcePath(body.path as string)), "all"), /Eigenvalues/);
	});

	it("refuses an oversized upload at presign, and a body larger than presigned at PUT", async () => {
		const big = await presign("user-a", { name: "big.pdf", size: 25 * 1024 * 1024 + 1, mime: "application/pdf" });
		assert.equal(big.status, 413);
		const pdf = tinyPdf("x");
		const signed = await presign("user-a", { name: "n.pdf", size: pdf.byteLength, mime: "application/pdf" });
		assert.equal((await put(signed.body.url, new Uint8Array([...pdf, 0x20]), "application/pdf")).status, 403);
		assert.equal((await finalize("user-a", signed.body.uploadId)).status, 409, "nothing stored yet");
	});

	it("refuses types that are not accepted or do not match the extension", async () => {
		assert.equal((await presign("user-a", { name: "run.exe", size: 10, mime: "application/octet-stream" })).status, 415);
		assert.equal((await presign("user-a", { name: "notes.pdf", size: 10, mime: "text/plain" })).status, 415);
		assert.equal((await presign("user-a", { name: "../x.pdf", size: 10, mime: "application/pdf" })).status, 400);
	});

	it("refuses bytes that are not the claimed type, and deletes them", async () => {
		const fake = new TextEncoder().encode("not a pdf at all");
		const { signed, status } = await upload("user-a", "fake.pdf", fake, "application/pdf");
		assert.equal(status, 415);
		assert.equal(await blobStore().get(signed.key), null);
		const rows = await db.asUser("user-a", (c) => c.query("SELECT 1 FROM uploads WHERE id = $1", [signed.uploadId]));
		assert.equal(rows.rows.length, 0);
	});

	it("refuses a hash mismatch", async () => {
		const text = new TextEncoder().encode("# Notes\n");
		const { signed, status } = await upload("user-a", "n.md", text, "text/markdown", { sha256: sha(new TextEncoder().encode("other")) });
		assert.equal(status, 400);
		assert.equal(await blobStore().get(signed.key), null);
	});

	it("refuses finalizing another user's upload", async () => {
		const text = new TextEncoder().encode("B's notes\n");
		const signed = await presign("user-b", { name: "b.txt", size: text.byteLength, mime: "text/plain" });
		await put(signed.body.url, text, "text/plain");
		assert.equal((await finalize("user-a", signed.body.uploadId)).status, 404);
		assert.equal((await finalize("user-b", signed.body.uploadId)).status, 200);
	});

	it("needs a user context", async () => {
		await assert.rejects(handlePresign(post("/api/uploads/presign", { name: "a.txt", size: 1, mime: "text/plain" })), /No user context/);
	});
});

describe("hosted notes import by upload id", () => {
	let sessions: HostedSessions;
	before(async () => {
		sessions = await startHostedSessions(db);
		// withUser's ownership step claims a real lease and loads the user
		// through this loader (the fs stores; scratch as the app lays it out).
		configureUserDataLoader(async (userId) => ({ stores: desktopStores, scratchDir: load(userId), flush: async () => {}, dispose: async () => {} }));
		configureOwnershipForTests({ db: () => db.appPool, recover: async () => {} });
	});
	after(async () => {
		configureUserDataLoader(undefined);
		await sessions.stop();
	});

	it("imports an uploaded PDF and Markdown file without a multipart body", async () => {
		const original = extraction.importNotes;
		const seen: { filePath: string; text: string }[] = [];
		extraction.importNotes = async ({ filePath, text }) => { seen.push({ filePath, text }); return { nodes: 1, chains: 0 }; };
		try {
			const alice = await sessions.signIn(USER_A);
			const bob = await sessions.signIn(USER_B);
			const pdf = await upload(alice.userId, "lecture.pdf", tinyPdf("Fourier series converge"), "application/pdf");
			const md = await upload(alice.userId, "notes.md", new TextEncoder().encode("# Limits\n"), "text/markdown");
			const response = await POST(alice.request("/api/graph/import", { json: { uploads: [{ uploadId: pdf.signed.uploadId, path: "course/lecture.pdf" }, { uploadId: md.signed.uploadId, path: "notes.md" }] } }));
			assert.equal(response.status, 200, await response.clone().text());
			const { results } = await response.json() as { results: { ok: boolean; filePath: string }[] };
			assert.deepEqual(results.map((r) => r.ok), [true, true]);
			assert.match(seen.find((s) => s.filePath === "course/lecture.pdf")!.text, /Fourier series converge/);
			assert.equal(seen.find((s) => s.filePath === "notes.md")!.text, "# Limits\n");

			const multipart = new FormData();
			multipart.append("files", new File(["x"], "x.md"));
			const refused = await POST(alice.request("/api/graph/import", { body: multipart }));
			assert.equal(refused.status, 415);
			const foreign = await POST(bob.request("/api/graph/import", { json: { uploads: [{ uploadId: md.signed.uploadId, path: "notes.md" }] } }));
			assert.equal(foreign.status, 404);
			const signedOut = await POST(new Request(`${sessions.base}/api/graph/import`, { method: "POST", headers: { origin: sessions.base, "content-type": "application/json" }, body: "{}" }));
			assert.equal(signedOut.status, 401);
		} finally { extraction.importNotes = original; }
	});
});
