/** The ids, the hashes and the pictures of the sync (ADR 0005, sections 1 and 3). */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { canonicalJson, hashOf, hashOfSet, sha256Hex } from "@orbitutor/core/sync/hash";
import { acceptsFamilyId, copyId, handoffIdOf, isArgumentId, isCopyId, isFolderId, isIdeaId, isImageId, isMessageId, isNewFamilyId, isNoteId, sameFileId } from "@orbitutor/core/sync/ids";
import { attachImages, detachImages, imageIdOf, type ImageBytes } from "@orbitutor/core/sync/images";
import { SYNC_LIMITS } from "@orbitutor/core/sync/limits";

const none = () => false;

describe("ids from the other device", () => {
	it("accepts each lesson id that the apps make", () => {
		for (const id of ["chat_mv27rrra_feff23b6", "chat_abc123_00000000", "chat_abc123def456_ffffffff"]) assert.equal(acceptsFamilyId(id, none), true, id);
	});

	const HOSTILE = [
		"CHAT_MV27RRRA_FEFF23B6",
		"chat_mv27rrra_FEFF23B6",
		"chat_abc12_00000000",
		"chat_abc123def4567_00000000",
		"chat_mv27rrra_feff23b6x",
		"xchat_mv27rrra_feff23b6",
		"chat_mv27rrra_feff23b6\n",
		`fork_${"0".repeat(32)}`,
		`FORK_${"0".repeat(32)}`,
		"__proto__",
		"constructor",
		"con",
		"nul",
		"../x",
		"..%2fx",
		"%2e%2e%2fx",
		"a/b",
		"",
		"a".repeat(10_000),
		7,
		null,
		undefined,
		["chat_mv27rrra_feff23b6"],
	];
	it("refuses a hostile id for a new family", () => {
		for (const id of HOSTILE) assert.equal(acceptsFamilyId(id, none), false, String(id).slice(0, 40));
	});

	it("accepts an older form only for a lesson that this device has", () => {
		const known = (id: string) => id === "old-lesson_1";
		assert.equal(acceptsFamilyId("old-lesson_1", known), true);
		assert.equal(acceptsFamilyId("old-lesson_2", known), false);
	});

	it("never accepts a copy id, a path or a long id, also for a known lesson", () => {
		for (const id of [`fork_${"a".repeat(32)}`, "Fork_x", "../x", "a".repeat(129)]) assert.equal(acceptsFamilyId(id, () => true), false, id);
	});

	it("finds an id that is the same file on macOS and Windows", () => {
		assert.equal(sameFileId("chat_abc", ["x", "CHAT_ABC"]), "CHAT_ABC");
		assert.equal(sameFileId("CHAT_ABC", ["chat_abc"]), "chat_abc");
		assert.equal(sameFileId("chat_abc", ["chat_abc", "chat_abd"]), null);
	});

	it("checks the other forms from the start to the end", () => {
		const uuid = "folder_0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f";
		const FORMS: [(id: unknown) => boolean, string, string[]][] = [
			[isMessageId, "Msg_1-a", ["", "a b", "a.b", "é", "a".repeat(129)]],
			[isFolderId, uuid, [uuid.toUpperCase(), uuid.slice(0, -1), "folder_1", `x${uuid}`]],
			[isNoteId, "src_0123456789ab", ["xsrc_0123456789ab", "src_0123456789a", "src_0123456789abc", "src_0123456789AB"]],
			[isIdeaId, "n_0123456789ab", ["xn_0123456789ab", "n_0123456789a", "n_0123456789abc", "arg_0123456789ab"]],
			[isArgumentId, "arg_0123456789ab", ["xarg_0123456789ab", "arg_0123456789a", "arg_0123456789abc", "n_0123456789ab"]],
			[isImageId, "0".repeat(64), ["__proto__", "0".repeat(63), "0".repeat(65), "g".repeat(64)]],
			[isNewFamilyId, "chat_mv27rrra_feff23b6", ["chat_mv27rrra"]],
		];
		for (const [test, good, bad] of FORMS) {
			assert.equal(test(good), true, good);
			for (const id of [...bad, `${good}\n`, ` ${good}`, `../${good}`, 1, null]) assert.equal(test(id), false, String(id));
		}
		assert.equal(isMessageId("a".repeat(128)), true);
	});

	it("knows the copies", () => {
		assert.equal(isCopyId("fork_1"), true);
		assert.equal(isCopyId("FORK_1"), true);
		assert.equal(isCopyId("chat_fork_1"), false);
	});
});

describe("the id of a copy", () => {
	it("is a hash of the family, a separator and the message", () => {
		const hash = createHash("sha256").update("chat_1\nmsg_1").digest("hex");
		assert.equal(copyId("chat_1", "msg_1"), `fork_${hash.slice(0, 32)}`);
		assert.equal(copyId("chat_1", "msg_1").length, 37);
	});
	it("is different when the separator is at another place", () => assert.notEqual(copyId("chat_1", "1a"), copyId("chat_11", "a")));
	it("the handoff of a copy uses the family", () => assert.equal(handoffIdOf("chat_1"), "steer_probe_chat_1"));
});

describe("hashes", () => {
	it("is the SHA-256 of the UTF-8 bytes", () => {
		for (const text of ["", "abc", "é 日本 😀", "x".repeat(1000)]) assert.equal(sha256Hex(text), createHash("sha256").update(text).digest("hex"));
	});
	it("does not see the order of the fields or a field with no value", () => {
		assert.equal(canonicalJson({ b: [1, { d: null, c: "x" }], a: true, e: undefined }), '{"a":true,"b":[1,{"c":"x","d":null}]}');
		assert.equal(hashOf({ a: 1, b: 2 }), hashOf({ b: 2, a: 1, c: undefined }));
	});
	it("sees the order of a list", () => assert.notEqual(hashOf([1, 2]), hashOf([2, 1])));
	it("writes a missing item of a list as JSON does", () => assert.equal(canonicalJson([undefined, 1]), JSON.stringify([undefined, 1])));
	it("keeps a field with the name __proto__", () => assert.equal(canonicalJson(JSON.parse('{"__proto__":{"a":1}}')), '{"__proto__":{"a":1}}'));
	it("a set has no order and no doubles", () => {
		assert.equal(hashOfSet(["b", "a", "b"]), hashOfSet(["a", "b"]));
		assert.notEqual(hashOfSet(["a"]), hashOfSet(["a", "b"]));
	});
});

describe("pictures", () => {
	const data = Buffer.from([0, 200, 255, 10]).toString("base64");
	const id = createHash("sha256").update(Buffer.from([0, 200, 255, 10])).digest("hex");
	const message = { content: [{ type: "text", text: "a" }, { type: "image", mimeType: "image/png", data }], details: { images: { answer: [{ type: "image", mimeType: "image/png", data }] } } };

	it("the id is the SHA-256 of the bytes", () => assert.equal(imageIdOf(data), id));
	it("travel with the id in place of the bytes, and come back equal", () => {
		const found = new Map<string, ImageBytes>();
		const wire = detachImages(message, found);
		assert.deepEqual(wire.content[1], { type: "image", mimeType: "image/png", sha256: id });
		assert.equal(JSON.stringify(wire).includes(data), false);
		assert.deepEqual([...found], [[id, { mimeType: "image/png", data }]]);
		assert.deepEqual(attachImages(wire, (key) => found.get(key)?.data ?? null), message);
	});
	it("a missing picture keeps its id for the next sync", () => {
		const missing = new Set<string>();
		const wire = detachImages(message);
		assert.deepEqual(attachImages(wire, () => null, missing), wire);
		assert.deepEqual([...missing], [id]);
	});
	it("does not change other data or a picture with no bytes", () => {
		const other = { type: "image", mimeType: "image/png", data: "" };
		assert.deepEqual(detachImages([other, { type: "image" }, null, 1]), [other, { type: "image" }, null, 1]);
		assert.deepEqual(message.content[1], { type: "image", mimeType: "image/png", data });
	});
});

it("the limits are the numbers of section 9 of the ADR", () => {
	const MB = 1024 * 1024;
	assert.deepEqual(
		{ ...SYNC_LIMITS },
		{
			versionBytes: 26 * MB, messages: 5000, textChars: 1_000_000, planSteps: 500, planEdges: 2000, sideChats: 1000, sideChatBytes: 3 * MB, sideMessageBytes: 2 * MB, itemValues: 150_000, lessonBytes: 17 * MB, lessonValues: 1_000_000, planBytes: MB / 2, usageLines: 10_000, usageBytes: MB,
			versions: 40, deletes: 1000, deleteIds: 500_000, deleteBytes: 24 * MB, familyBytes: 200 * MB,
			strangeDeletes: 10_000, strangeDeleteIds: 1_000_000, jsonDepth: 40, jsonValues: 2_000_000,
			graphBytes: 26 * MB, graphLines: 100_000, removedNotes: 20_000, aliases: 1000, points: 5000, premises: 20, graphTextChars: 5000, viewSteps: 2_000_000,
			organizationBytes: 26 * MB, folders: 10_000, places: 20_000, folderLevels: 20, nameChars: 200, fileNameChars: 255,
			practiceBytes: 26 * MB, imageBytes: 2 * MB, stagingBytes: 200 * MB,
			requestsPerMinute: 600, bodyMs: 120_000, newBytesPerDay: 2048 * MB, newBytesTotal: 10_240 * MB, newLessonsTotal: 10_000, freeDiskBytes: 1024 * MB,
			trashDays: 30, clockAheadMs: 86_400_000, lastTime: Date.UTC(9999, 11, 31, 23, 59, 59, 999),
		},
	);
});
