import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { HEALTHZ, PAGES } from "../contracts.ts";
import { ApiClient, signIn } from "../lib/http-client.ts";
import { USER_A } from "../../dev/mock-oidc.ts";
import { REPO_ROOT, serverEntry } from "../stack/app-instance.ts";
import { startStack } from "../stack/stack.ts";

const gitStatus = () => execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: REPO_ROOT, encoding: "utf8" });

// `npm run e2e -w @orbitutor/web` makes the build first. Run alone, the
// harness project skips this test without the build, except on CI.
const built = fs.existsSync(serverEntry("e2e"));
test.skip(!built && !process.env.CI, "needs the e2e build: run `npm run build:e2e -w @orbitutor/web` first");

test("N instances run one e2e build, each with its own port, machine id and dirs, and change no tracked file", async () => {
	test.setTimeout(300_000);
	const before = gitStatus();
	const stack = await startStack({ apps: true, instances: 3, users: [USER_A] });
	let stopped = false;
	try {
		const { instances } = stack;
		expect(instances.map((i) => i.id)).toEqual(["e2e-machine-a", "e2e-machine-b", "e2e-machine-c"]);
		// One build: every instance starts the same standalone server.
		expect(new Set(instances.map((i) => i.entry))).toEqual(new Set([serverEntry("e2e")]));
		expect(instances.every((i) => i.build === "e2e")).toBe(true);
		// Own port, FLY_MACHINE_ID, data and scratch dirs; the blob dir (R2's
		// stand-in) is shared, so a user moved to another machine finds their objects.
		const distinct = (values: Array<string | number | undefined>) => expect(new Set(values).size).toBe(instances.length);
		distinct(instances.map((i) => i.port));
		distinct(instances.map((i) => i.env.FLY_MACHINE_ID));
		expect(instances.map((i) => i.env.FLY_MACHINE_ID)).toEqual(instances.map((i) => i.id));
		distinct(instances.map((i) => i.env.LH_DATA_DIR));
		distinct(instances.map((i) => i.env.ORBITUTOR_SCRATCH_DIR));
		expect(new Set(instances.map((i) => i.env.ORBITUTOR_BLOB_DIR)).size).toBe(1);
		for (const instance of instances) for (const dir of [instance.env.LH_DATA_DIR!, instance.env.ORBITUTOR_SCRATCH_DIR!]) expect(dir.startsWith(stack.root), dir).toBe(true);

		for (const instance of instances) {
			expect(instance.running(), instance.id).toBe(true);
			expect((await fetch(`${instance.url}${HEALTHZ}`)).status, instance.id).toBe(200);
		}
		// The router spreads requests over every instance.
		const servedBy = new Set<string>();
		for (let i = 0; i < instances.length * 2; i++) {
			const res = await fetch(`${stack.url}${HEALTHZ}`);
			expect(res.status).toBe(200);
			servedBy.add(res.headers.get("x-e2e-served-by") ?? "");
		}
		expect(servedBy).toEqual(new Set(instances.map((i) => i.id)));

		// The page network policy reaches the browser (docs/adr/0007-page-network-policy.md):
		// on /sign-in from the Next config, on a signed-in page from proxy.ts.
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		for (const [who, page] of [[new ApiClient(stack.url), PAGES.signIn], [client, PAGES.chatNew]] as const) {
			const res = await who.request(page);
			await res.arrayBuffer();
			expect(res.status, page).toBe(200);
			expect(res.headers.get("content-security-policy"), page).toMatch(/^img-src 'self' data: blob:( https:\/\/[^ ;,]+)?; media-src 'self' data: blob:; font-src 'self' [^;,]+; style-src 'self' [^;,]+$/);
		}

		// A machine crash and restart, as the failover suite does.
		const [first] = instances;
		await first!.kill();
		expect(first!.running()).toBe(false);
		expect((await fetch(`${stack.url}${HEALTHZ}`)).status).toBe(200);
		await first!.start();
		expect((await fetch(`${first!.url}${HEALTHZ}`)).status).toBe(200);

		expect(gitStatus(), "a running instance changed the working tree").toBe(before);
		await stack.stop();
		stopped = true;
		for (const instance of instances) expect(instance.running(), instance.id).toBe(false);
		expect(fs.existsSync(stack.root)).toBe(false);
	} finally {
		if (!stopped) await stack.stop();
	}
	expect(gitStatus(), "the e2e run changed the working tree").toBe(before);
});
