/**
 * The chat / job / plugin-record store contract, run against the fs adapters
 * (src/store/) and the hosted Postgres adapters (src/store/pg/). Cases live in
 * tests/store-contract/{chat,job,plugin}-*.ts. Runs under an isolated
 * LH_DATA_DIR (set before any config-loading import).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-contract-2a-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { fsContractAdapter, pgContractAdapter } = await import("./store-contract/chat-job-plugin-harness.ts");
const { chatEventCases } = await import("./store-contract/chat-events.ts");
const { chatRecordCases } = await import("./store-contract/chat-records.ts");
const { jobStoreCases } = await import("./store-contract/job-store.ts");
const { pluginRecordCases } = await import("./store-contract/plugin-records.ts");
type Adapter = Awaited<ReturnType<typeof fsContractAdapter>>;

for (const [name, make] of [["fs", fsContractAdapter], ["pg", pgContractAdapter]] as const) {
	describe(`store contract (${name})`, () => {
		let adapter: Adapter;
		before(async () => { adapter = await make(); });
		after(async () => {
			await adapter?.close();
			if (name === "pg") fs.rmSync(TMP_DATA, { recursive: true, force: true });
		});
		const open = () => adapter.open();
		chatEventCases(open);
		chatRecordCases(open);
		jobStoreCases(open);
		pluginRecordCases(open);
	});
}
