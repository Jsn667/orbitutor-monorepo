/**
 * scripts/db.mjs on a computer with no Postgres binaries: it uses the postgres
 * service of docker-compose.hosted.yml. A fake `docker` records the calls.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const SCRIPT = path.resolve("scripts/db.mjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-db-"));
const calls = path.join(dir, "calls");
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const skip = fs.existsSync("/opt/homebrew/opt/postgresql@18/bin/initdb") && "Homebrew Postgres is installed";

function run(command: string, dockerExit = 0) {
	fs.writeFileSync(path.join(dir, "docker"), `#!/bin/sh\necho "$@" >> "${calls}"\nexit ${dockerExit}\n`, { mode: 0o755 });
	fs.rmSync(calls, { force: true });
	const { PG_BIN: _, ...env } = process.env;
	const result = spawnSync(process.execPath, [SCRIPT, command], { env: { ...env, PATH: `${dir}:${process.env.PATH}` }, encoding: "utf8" });
	return { ...result, docker: fs.readFileSync(calls, "utf8") };
}

test("start brings up only the postgres service and prints the usual URLs", { skip }, () => {
	const { status, stdout, docker } = run("start");
	assert.equal(status, 0);
	assert.match(docker, /^compose -p orbitutor-dev -f \S+docker-compose\.hosted\.yml up -d --wait postgres\n$/);
	assert.match(stdout, /DATABASE_URL=postgres:\/\/orbitutor_app:orbitutor_app_dev@127\.0\.0\.1:54329\/orbitutor/);
});

test("stop keeps the container, so the data stays", { skip }, () => {
	const { status, docker } = run("stop");
	assert.equal(status, 0);
	assert.match(docker, / stop postgres\n$/);
});

test("Docker does not run: the message says what to do", { skip }, () => {
	const { status, stderr } = run("start", 1);
	assert.notEqual(status, 0);
	assert.match(stderr, /Start Docker, or set PG_BIN/);
});
