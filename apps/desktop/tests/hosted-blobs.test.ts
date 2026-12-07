/**
 * Hosted object storage (web app WS6): key layout and per-user prefixing,
 * the S3 driver (fake client; presigned URLs signed offline), the
 * filesystem driver, its signed same-origin PUT, and the production refusal.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-blobs-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
const {
	blobsFor, configureBlobStore, createBlobStoreFromEnv, createFsBlobStore, createS3BlobStore, exportKey, userKey, verifyFsUploadToken,
} = await import("../src/server/hosted/blobs.ts");
const { handleFsUpload } = await import("../src/server/hosted/uploads-fs.ts");

const savedEnv = { ...process.env };
afterEach(() => {
	for (const name of ["NODE_ENV", "R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "ORBITUTOR_HOSTED", "ORBITUTOR_BLOB_DIR"]) {
		if (savedEnv[name] === undefined) delete process.env[name];
		else process.env[name] = savedEnv[name];
	}
	configureBlobStore(undefined);
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

describe("key layout", () => {
	it("prefixes user keys with u/<userId>/ and puts exports at the bucket root", () => {
		assert.equal(userKey("abc", "uploads/u_1/notes.pdf"), "u/abc/uploads/u_1/notes.pdf");
		assert.equal(exportKey("abc", "e1"), "exports/abc/e1.zip");
	});

	it("refuses keys and ids that could leave their prefix", () => {
		for (const key of ["", "/abs", "a/../b", "a//b", "./a", "a\\b", "a/\u0000"]) assert.throws(() => userKey("abc", key), /Invalid blob key/, key);
		for (const id of ["", "a/b", "..", "a b"]) assert.throws(() => userKey(id, "x"), /Invalid user id/, id);
		assert.throws(() => exportKey("abc", "../x"), /Invalid export id/);
	});
});

describe("filesystem driver", () => {
	it("stores, lists and deletes per user, never across users", async () => {
		const store = createFsBlobStore(path.join(directory, "fs-1"));
		const a = blobsFor("user-a", store);
		const b = blobsFor("user-b", store);
		await a.put("plugins/flashcards/flashcards.json", new TextEncoder().encode("{}"), "application/json");
		await a.put("uploads/u_1/n.md", new TextEncoder().encode("# n"), "text/markdown");
		await b.put("uploads/u_2/m.md", new TextEncoder().encode("# m"), "text/markdown");
		assert.deepEqual((await a.list("")).sort(), ["plugins/flashcards/flashcards.json", "uploads/u_1/n.md"]);
		assert.deepEqual(await a.list("uploads/"), ["uploads/u_1/n.md"]);
		assert.deepEqual(await b.list("plugins/"), []);
		assert.equal(new TextDecoder().decode((await a.get("uploads/u_1/n.md"))!), "# n");
		assert.equal(await b.get("uploads/u_1/n.md"), null);
		await a.delete("uploads/u_1/n.md");
		assert.equal(await a.get("uploads/u_1/n.md"), null);
		await assert.rejects(a.get("../user-b/uploads/u_2/m.md"), /Invalid blob key/);
	});

	it("is refused in production without an S3 endpoint", () => {
		(process.env as Record<string, string>).NODE_ENV = "production";
		delete process.env.R2_ENDPOINT;
		assert.throws(() => createBlobStoreFromEnv(), /not allowed in production/);
		(process.env as Record<string, string>).NODE_ENV = "test";
		assert.equal(createBlobStoreFromEnv().kind, "fs");
	});

	it("presigns a same-origin PUT whose token binds key, size, type and expiry", async () => {
		process.env.ORBITUTOR_BLOB_DIR = path.join(directory, "fs-2");
		const store = createBlobStoreFromEnv();
		configureBlobStore(store);
		const key = "u/user-a/uploads/u_1/a.txt";
		const { url, headers } = await store.presignPut(key, { contentLength: 5, contentType: "text/plain", expiresIn: 3600, origin: "http://localhost:3000" });
		assert.equal(new URL(url).origin, "http://localhost:3000");
		const token = url.split("/").pop()!;
		const grant = verifyFsUploadToken(token);
		assert.deepEqual(grant, { key, contentLength: 5, contentType: "text/plain" });
		assert.equal(verifyFsUploadToken(token, Date.now() + 301_000), null, "expires after at most 5 minutes");
		assert.equal(verifyFsUploadToken(`${token.slice(0, -2)}xx`), null, "tampered signature");
		const [body, mac] = token.split(".");
		const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), k: "u/user-b/uploads/u_1/a.txt" })).toString("base64url");
		assert.equal(verifyFsUploadToken(`${forged}.${mac}`), null, "another key under the same signature");

		process.env.ORBITUTOR_HOSTED = "1";
		const put = (bytes: string, init: { type?: string; token?: string } = {}) => handleFsUpload(new Request(url, { method: "PUT", body: bytes, headers: { "content-type": init.type ?? headers["content-type"]! } }), init.token ?? token);
		assert.equal((await put("hello!")).status, 403, "larger body");
		assert.equal((await put("hey")).status, 403, "smaller body");
		assert.equal((await put("hello", { type: "text/markdown" })).status, 403, "other type");
		assert.equal((await put("hello", { token: `${forged}.${mac}` })).status, 403, "forged token");
		assert.equal((await put("hello")).status, 200);
		assert.equal(new TextDecoder().decode((await store.get(key))!), "hello");

		(process.env as Record<string, string>).NODE_ENV = "production";
		assert.equal((await put("hello")).status, 404, "never served in production");
		(process.env as Record<string, string>).NODE_ENV = "test";
		process.env.R2_ENDPOINT = "http://127.0.0.1:9";
		assert.equal((await put("hello")).status, 404, "never served when S3 is configured");
		delete process.env.R2_ENDPOINT;
		delete process.env.ORBITUTOR_HOSTED;
		assert.equal((await put("hello")).status, 404, "never served on the desktop");
	});
});

describe("S3 driver", () => {
	it("sends prefixed keys to the bucket and pages through listings", async () => {
		const sent: unknown[] = [];
		const objects = new Map<string, Uint8Array>();
		const client = {
			async send(command: unknown) {
				sent.push(command);
				if (command instanceof PutObjectCommand) { objects.set(command.input.Key!, command.input.Body as Uint8Array); return {}; }
				if (command instanceof GetObjectCommand) {
					const bytes = objects.get(command.input.Key!);
					if (!bytes) throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
					return { Body: { transformToByteArray: async () => bytes } };
				}
				if (command instanceof DeleteObjectCommand) { objects.delete(command.input.Key!); return {}; }
				if (command instanceof ListObjectsV2Command) {
					const keys = [...objects.keys()].filter((k) => k.startsWith(command.input.Prefix!)).sort();
					const start = command.input.ContinuationToken ? Number(command.input.ContinuationToken) : 0;
					const page = keys.slice(start, start + 1);
					return { Contents: page.map((Key) => ({ Key })), IsTruncated: start + 1 < keys.length, NextContinuationToken: String(start + 1) };
				}
				throw new Error("unexpected command");
			},
		};
		const store = createS3BlobStore({ client, bucket: "orbitutor" });
		const a = blobsFor("user-a", store);
		await a.put("plugins/flashcards/a.json", new Uint8Array([1]), "application/octet-stream");
		await a.put("plugins/flashcards/b.json", new Uint8Array([2]), "application/octet-stream");
		await blobsFor("user-b", store).put("plugins/flashcards/c.json", new Uint8Array([3]), "application/octet-stream");
		assert.deepEqual([...objects.keys()].sort(), ["u/user-a/plugins/flashcards/a.json", "u/user-a/plugins/flashcards/b.json", "u/user-b/plugins/flashcards/c.json"]);
		assert.deepEqual(await a.list("plugins/"), ["plugins/flashcards/a.json", "plugins/flashcards/b.json"]);
		assert.deepEqual(await a.get("plugins/flashcards/b.json"), new Uint8Array([2]));
		assert.equal(await a.get("plugins/flashcards/c.json"), null);
		await a.delete("plugins/flashcards/a.json");
		assert.equal(objects.has("u/user-a/plugins/flashcards/a.json"), false);
		assert.ok(sent.every((c) => (c as { input: { Bucket?: string } }).input.Bucket === "orbitutor"));
	});

	it("presigns a PUT that signs content-length and content-type and expires within 5 minutes", async () => {
		const client = new S3Client({ endpoint: "https://account.r2.example", region: "auto", forcePathStyle: true, credentials: { accessKeyId: "AKID", secretAccessKey: "secret" } });
		const store = createS3BlobStore({ client, bucket: "orbitutor" });
		const { url, headers } = await store.presignPut("u/user-a/uploads/u_1/notes.pdf", { contentLength: 1234, contentType: "application/pdf", expiresIn: 3600, origin: "http://ignored" });
		const parsed = new URL(url);
		assert.equal(parsed.origin, "https://account.r2.example");
		assert.equal(parsed.pathname, "/orbitutor/u/user-a/uploads/u_1/notes.pdf");
		assert.equal(parsed.searchParams.get("X-Amz-Expires"), "300");
		assert.deepEqual(parsed.searchParams.get("X-Amz-SignedHeaders")?.split(";").sort(), ["content-length", "content-type", "host"]);
		assert.deepEqual(headers, { "content-type": "application/pdf" });
	});
});
