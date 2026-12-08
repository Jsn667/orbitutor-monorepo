import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { PG_ROLES } from "../contracts.ts";
import { startStack } from "../stack/stack.ts";

test("the stack starts Postgres, the mock IdP, the fake model, the fake pi.dev and the router, and stops them all", async () => {
	test.setTimeout(180_000);
	const stack = await startStack({ apps: false, script: { unknown: [{ text: "hi" }] } });
	let stopped = false;
	try {
		expect(await stack.pg.sql("SELECT current_database()", PG_ROLES.database)).toBe(PG_ROLES.database);
		expect(stack.databaseUrl).toContain(PG_ROLES.app);
		expect(stack.migrationUrl).toContain(PG_ROLES.owner);

		const discovery = await fetch(`${stack.oidc.issuer}/.well-known/openid-configuration`);
		expect(discovery.status).toBe(200);

		const models = (await (await fetch(`${stack.model.baseUrl}/models`)).json()) as { data: Array<{ id: string }> };
		expect(models.data.map((m) => m.id)).toEqual(["fake-strong", "fake-cheap"]);
		expect((await fetch(`${stack.catalog.origin}/api/models/providers/openai?types=chat`)).status).toBe(200);
		expect((await fetch(`${stack.catalog.origin}/api/models/providers/anthropic?types=chat`)).status).toBe(404);

		// No apps requested: the router has no machine to send to.
		expect((await fetch(`${stack.url}/api/healthz`)).status).toBe(503);
		expect(stack.instances).toEqual([]);
		expect(fs.existsSync(stack.root)).toBe(true);

		await stack.stop();
		stopped = true;
		expect(fs.existsSync(stack.root)).toBe(false);
		expect(fs.existsSync(stack.pg.dataDir)).toBe(false);
		await expect(fetch(`${stack.oidc.issuer}/.well-known/openid-configuration`)).rejects.toThrow();
		await expect(fetch(`${stack.model.baseUrl}/models`)).rejects.toThrow();
		await expect(fetch(`${stack.catalog.origin}/api/models/providers/openai?types=chat`)).rejects.toThrow();
		await expect(fetch(`${stack.url}/`)).rejects.toThrow();
	} finally {
		if (!stopped) await stack.stop();
	}
});
