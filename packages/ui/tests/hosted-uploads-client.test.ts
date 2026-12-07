/**
 * Browser side of hosted uploads (web app WS6): presign → PUT → finalize
 * with the signed headers, the sha256 sent at presign, and the server's
 * refusal surfaced. No probe ever runs without the hosted shell.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { hostedUploadsAvailable, uploadFile, uploadFilesForDraft } from "../src/lib/hosted-uploads.ts";

describe("hosted upload client", () => {
	it("presigns with name, size, type and sha256, PUTs with the signed headers, then finalizes", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = (async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			if (url === "/api/uploads/presign") return Response.json({ uploadId: "u_1", url: "https://r2.example/b/u/a/uploads/u_1/n.md?sig", key: "u/a/uploads/u_1/n.md", headers: { "content-type": "text/markdown" } });
			if (url.startsWith("https://r2.example/")) return new Response(null, { status: 200 });
			if (url === "/api/uploads/finalize") return Response.json({ uploadId: "u_1", name: "n.md", mime: "text/markdown", size: 3, sha256: "x", path: "~/uploads/u_1/n.md" });
			throw new Error(`unexpected ${url}`);
		}) as typeof fetch;
		const result = await uploadFile(new File(["# n"], "n.md"), fetchImpl);
		assert.equal(result.path, "~/uploads/u_1/n.md");
		const presign = JSON.parse(calls[0]!.init.body as string);
		assert.deepEqual(presign, { name: "n.md", size: 3, mime: "text/markdown", sha256: createHash("sha256").update("# n").digest("hex") });
		assert.equal(calls[1]!.init.method, "PUT");
		assert.deepEqual(calls[1]!.init.headers, { "content-type": "text/markdown" });
		assert.deepEqual(JSON.parse(calls[2]!.init.body as string), { uploadId: "u_1" });
		assert.equal(hostedUploadsAvailable(), false, "nothing probed");
	});

	it("reports refused files per file and keeps the uploaded ones", async () => {
		const fetchImpl = (async (url: string) => {
			if (url === "/api/uploads/presign") return Response.json({ error: "Too big. Max 25 MB." }, { status: 413 });
			throw new Error(`unexpected ${url}`);
		}) as typeof fetch;
		const { paths, failures } = await uploadFilesForDraft([new File(["x"], "a.pdf"), new File(["x"], "b.exe")], fetchImpl);
		assert.deepEqual(paths, []);
		assert.deepEqual(failures, ["a.pdf: Too big. Max 25 MB.", "b.exe: This file type can't be uploaded."]);
	});
});
