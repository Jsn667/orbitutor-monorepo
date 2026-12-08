/**
 * The graph family's singletons, run against every adapter: the format
 * stamp (moved here from tests/schema-stamps.test.ts), render settings and
 * source organization.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { CURRENT_GRAPH_FORMAT_VERSION } from "@orbitutor/core/contracts/graph";
import { DEFAULT_RENDER_SETTINGS, sanitizeRenderSettings } from "@orbitutor/core/render-settings";
import { emptySourceOrganization, placeImportedSource } from "@orbitutor/core/source-organization";
import { subscribe, type ServerEvent } from "@orbitutor/core/events";
import { node } from "./graph-cases.ts";
import type { GraphHarness } from "./graph-harness.ts";

const NEWER = /older than its data|format version 99/;

export function graphMetaContract(h: GraphHarness): void {
	describe(`graph format stamp (${h.name})`, () => {
		beforeEach(() => h.reset());

		it("reads never write — no stamp appears from reading alone", async () => {
			const s = h.stores();
			assert.deepEqual(s.graphStore.readNodes(), [], "ledger reads fine without a stamp");
			assert.deepEqual(s.graphStore.readSources(), []);
			assert.equal(s.renderSettingsStore.readRenderSettings(), null, "render-settings reads fine without a stamp");
			assert.deepEqual(s.sourceOrganizationStore.read(), emptySourceOrganization());
			s.graphFormatStore.assertGraphFormat();
			assert.equal(await h.formatStamp(), null, "reads did NOT create the stamp (lazy = write-side only)");
		});

		it("the first ledger append creates the stamp at the current version", async () => {
			h.stores().graphStore.appendNode(node("n_stamp0", { provenance: [] }));
			assert.equal(await h.formatStamp(), CURRENT_GRAPH_FORMAT_VERSION);
			await h.reload();
			assert.equal(h.stores().graphStore.readNodes().length, 1, "the ledger reads back with the stamp present");
		});

		it("a source write stamps; positions and the rewrite seam never do (fs parity)", async () => {
			h.stores().graphStore.writePositions({ n_a: { x: 1, y: 2 } });
			h.stores().graphStore.rewriteLedgers({ nodes: [node("n_a")] });
			assert.equal(await h.formatStamp(), null);
			h.stores().graphStore.upsertSource({ id: "src_a", filePath: "/a.md", importedAt: "x" });
			assert.equal(await h.formatStamp(), CURRENT_GRAPH_FORMAT_VERSION);
		});

		it("a NEWER stamp is refused honestly, and the refusal never rewrites it", async () => {
			h.stores().graphStore.appendNode(node("n_a"));
			await h.setFormatStamp(99);
			const s = h.stores();
			assert.throws(() => s.graphStore.readNodes(), NEWER);
			assert.throws(() => s.graphStore.readChains(), NEWER);
			assert.throws(() => s.graphStore.readCheckpoints(), NEWER);
			assert.throws(() => s.graphStore.readCoverage(), NEWER);
			assert.throws(() => s.graphStore.readSources(), NEWER);
			assert.throws(() => s.graphStore.upsertSource({ id: "src_a", filePath: "/a.md", importedAt: "x" }), NEWER);
			assert.throws(() => s.graphFormatStore.assertGraphFormat(), NEWER);
			assert.throws(() => s.renderSettingsStore.readRenderSettings(), NEWER);
			assert.throws(() => s.sourceOrganizationStore.read(), NEWER);
			assert.throws(() => s.sourceOrganizationStore.write(emptySourceOrganization()), NEWER);
			s.graphStore.appendNode(node("n_b")); // appends never read the stamp (fs parity)
			assert.equal(await h.formatStamp(), 99, "the newer stamp survives untouched");
		});

		it("readGraphFormat: null before the first write, then the stamp (graph or meta write alike)", async () => {
			assert.equal(h.stores().graphFormatStore.readGraphFormat(), null);
			h.stores().graphStore.appendNode(node("n_read"));
			assert.deepEqual(h.stores().graphFormatStore.readGraphFormat(), { version: CURRENT_GRAPH_FORMAT_VERSION });
			await h.reload();
			assert.deepEqual(h.stores().graphFormatStore.readGraphFormat(), { version: CURRENT_GRAPH_FORMAT_VERSION });
		});

		it("render-settings: its write stamps the family too", async () => {
			const written = h.stores().renderSettingsStore.writeRenderSettings({ sizeUnits: "world", nodeSize: 3 });
			assert.equal(written.nodeSize, 3);
			assert.equal(await h.formatStamp(), CURRENT_GRAPH_FORMAT_VERSION, "the render-settings write stamped the family");
		});
	});

	describe(`render settings (${h.name})`, () => {
		beforeEach(() => h.reset());

		it("null on first boot; a write is sanitized, returned, and reads back after a reload", async () => {
			assert.equal(h.stores().renderSettingsStore.readRenderSettings(), null);
			const written = h.stores().renderSettingsStore.writeRenderSettings({ sizeUnits: "world", nodeSize: 3, bogus: true, labelSize: "big" });
			assert.deepEqual(written, sanitizeRenderSettings({ sizeUnits: "world", nodeSize: 3, bogus: true, labelSize: "big" }));
			for (const pass of ["live", "reloaded"]) {
				assert.deepEqual(h.stores().renderSettingsStore.readRenderSettings(), written, pass);
				await h.reload();
			}
			h.stores().renderSettingsStore.writeRenderSettings(DEFAULT_RENDER_SETTINGS);
			await h.reload();
			assert.deepEqual(h.stores().renderSettingsStore.readRenderSettings(), DEFAULT_RENDER_SETTINGS);
		});
	});

	describe(`source organization (${h.name})`, () => {
		beforeEach(() => h.reset());

		it("empty on first boot; a valid state round-trips, stamps, and announces sources-changed", async () => {
			const events: ServerEvent[] = [];
			const unsubscribe = subscribe((event) => events.push(event));
			try {
				let n = 0;
				const state = placeImportedSource(emptySourceOrganization(), "src_a", "Course/Week 1/a.md", () => ({ id: `folder_${++n}`, createdAt: "2026-10-30T00:00:00Z" }));
				h.stores().sourceOrganizationStore.write(state);
				assert.equal(events.filter((e) => e.type === "sources-changed").length, 1);
				assert.equal(await h.formatStamp(), CURRENT_GRAPH_FORMAT_VERSION);
				for (const pass of ["live", "reloaded"]) {
					assert.deepEqual(h.stores().sourceOrganizationStore.read(), state, pass);
					await h.reload();
				}
				const read = h.stores().sourceOrganizationStore.read();
				read.folders.length = 0;
				assert.deepEqual(h.stores().sourceOrganizationStore.read(), state, "reads are fresh objects");
			} finally {
				unsubscribe();
			}
		});

		it("an invalid state is refused before anything is written", async () => {
			const bad = { version: 1, folders: [{ id: "a", name: "A", parentId: "a", createdAt: "x" }], placements: {} };
			assert.throws(() => h.stores().sourceOrganizationStore.write(bad as never), /invalid or newer/);
			assert.equal(await h.formatStamp(), null);
			await h.reload();
			assert.deepEqual(h.stores().sourceOrganizationStore.read(), emptySourceOrganization());
		});
	});
}
