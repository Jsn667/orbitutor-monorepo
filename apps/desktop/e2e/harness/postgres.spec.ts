import fs from "node:fs";
import net from "node:net";
import { expect, test } from "@playwright/test";
import { PG_ROLES } from "../contracts.ts";
import { createAppDatabase, startPostgres } from "../stack/postgres.ts";

const listening = (port: number) =>
	new Promise<boolean>((resolve) => {
		const socket = net.connect(port, "127.0.0.1");
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", () => resolve(false));
	});

test("the launcher starts a throwaway cluster, creates the app roles and removes everything on stop", async () => {
	test.setTimeout(120_000);
	const pg = await startPostgres();
	try {
		expect(await listening(pg.port)).toBe(true);
		expect(await pg.sql("SELECT 1")).toBe("1");
		expect(fs.existsSync(pg.dataDir)).toBe(true);

		await createAppDatabase(pg, PG_ROLES, { owner: "o", app: "a" });
		const roles = await pg.sql(`SELECT rolname || ':' || rolbypassrls || ':' || rolsuper FROM pg_roles WHERE rolname IN ('${PG_ROLES.owner}', '${PG_ROLES.app}') ORDER BY rolname`);
		expect(roles.split("\n")).toEqual([`${PG_ROLES.app}:false:false`, `${PG_ROLES.owner}:false:false`]);
		expect(await pg.sql(`SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '${PG_ROLES.database}'`)).toBe(PG_ROLES.owner);

		await pg.sql("CREATE TABLE probe (secret text); INSERT INTO probe VALUES ('dump-me')", PG_ROLES.database);
		expect(await pg.dump(PG_ROLES.database)).toContain("dump-me");
	} finally {
		await pg.stop();
	}
	expect(fs.existsSync(pg.dataDir)).toBe(false);
	expect(await listening(pg.port)).toBe(false);
});

test("two clusters run side by side on different ports", async () => {
	test.setTimeout(120_000);
	const [a, b] = await Promise.all([startPostgres(), startPostgres()]);
	try {
		expect(a.port).not.toBe(b.port);
		await a.sql("CREATE DATABASE only_in_a");
		expect(await b.sql("SELECT count(*) FROM pg_database WHERE datname = 'only_in_a'")).toBe("0");
	} finally {
		await Promise.all([a.stop(), b.stop()]);
	}
});
