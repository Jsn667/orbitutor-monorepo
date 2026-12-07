/**
 * Hosted leases (WS3): the lease SQL (claim, renew, expiry, steal refusal,
 * boot_id takeover, release, the write fence), the process lease table
 * (self-fence at 20 s, owner cache) on a fake clock, and request routing
 * (`ensureOwnership`: replay header and fallback, cache invalidation, claim,
 * load timing, lease loss, drain, the loaded-user cap). Real Postgres via
 * startTestDb; the "other machine" is a second identity issuing the same SQL.
 */
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";
import { LeaseLostError } from "../src/store/pg/types.ts";
import {
	claimLease,
	createLeaseFence,
	LeaseTable,
	lookupLease,
	releaseLeases,
	renewLeases,
	type LeaseIdentity,
} from "../src/server/hosted/lease.ts";
import { configureOwnershipForTests, ensureOwnership, handleLeaseLost, heldEpoch, leaseTable, onLeaseLost, routeToOwner, withOwnerHeaders } from "../src/server/hosted/ownership.ts";
import { drainMachine, resetShutdownStateForTests, type MachineControl } from "../src/server/hosted/shutdown.ts";
import { configureUserDataLoader, getLoadedUserData, unregisterUserData, type UserData } from "../src/server/hosted/user-data.ts";
import { currentUser, type UserContext } from "../src/server/hosted/user-context.ts";
import type { Stores } from "../src/server/hosted/active-stores.ts";

const A: LeaseIdentity = { machineId: "machine-a", bootId: "boot-a1" };
const B: LeaseIdentity = { machineId: "machine-b", bootId: "boot-b1" };

let db: TestDb;
let users = 0;
async function newUser(): Promise<string> {
	const id = `user-${++users}`;
	await db.createUser(id);
	return id;
}
async function expire(userId: string): Promise<void> {
	await db.ownerPool.query("UPDATE user_leases SET expires_at = now() - interval '1 second' WHERE user_id = $1", [userId]);
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

before(async () => { db = await startTestDb(); });
after(async () => { await db?.stop(); });

describe("lease SQL", () => {
	it("claims a free lease at epoch 1 and refuses to steal an unexpired one", async () => {
		const user = await newUser();
		const first = await claimLease(db.appPool, user, A);
		assert.equal(first.claimed, true);
		assert.equal(first.lease.epoch, 1);
		assert.equal(first.lease.machineId, "machine-a");
		const steal = await claimLease(db.appPool, user, B);
		assert.equal(steal.claimed, false);
		assert.deepEqual([steal.lease.machineId, steal.lease.bootId, steal.lease.epoch, steal.lease.live], ["machine-a", "boot-a1", 1, true]);
		assert.ok(steal.lease.remainingMs > 25_000 && steal.lease.remainingMs <= 30_000);
	});

	it("an expired lease is claimed by another machine with epoch + 1", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		await expire(user);
		assert.equal((await lookupLease(db.appPool, user))?.live, false);
		const takeover = await claimLease(db.appPool, user, B);
		assert.equal(takeover.claimed, true);
		assert.equal(takeover.lease.epoch, 2);
		assert.equal((await lookupLease(db.appPool, user))?.machineId, "machine-b");
	});

	it("the same machine with a new boot_id takes over an unexpired lease", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		const restarted = await claimLease(db.appPool, user, { machineId: A.machineId, bootId: "boot-a2" });
		assert.equal(restarted.claimed, true);
		assert.equal(restarted.lease.epoch, 2);
		assert.equal(restarted.lease.bootId, "boot-a2");
	});

	it("renews only leases held at the given epoch, by this machine and boot", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		await db.ownerPool.query("UPDATE user_leases SET expires_at = now() + interval '5 seconds' WHERE user_id = $1", [user]);
		assert.deepEqual([...await renewLeases(db.appPool, A, [{ userId: user, epoch: 1 }])], [user]);
		assert.ok((await lookupLease(db.appPool, user))!.remainingMs > 25_000);
		assert.equal((await renewLeases(db.appPool, A, [{ userId: user, epoch: 7 }])).size, 0);
		assert.equal((await renewLeases(db.appPool, { machineId: A.machineId, bootId: "other" }, [{ userId: user, epoch: 1 }])).size, 0);
		assert.equal((await renewLeases(db.appPool, B, [{ userId: user, epoch: 1 }])).size, 0);
	});

	it("release expires the lease at once, so another machine claims without waiting", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		assert.equal((await releaseLeases(db.appPool, B, [{ userId: user, epoch: 1 }])).size, 0, "only the holder releases");
		assert.deepEqual([...await releaseLeases(db.appPool, A, [{ userId: user, epoch: 1 }])], [user]);
		const next = await claimLease(db.appPool, user, B);
		assert.equal(next.claimed, true);
		assert.equal(next.lease.epoch, 2);
	});

	it("the app role cannot touch user_leases except through the lease functions", async () => {
		await assert.rejects(db.appPool.query("SELECT * FROM user_leases"), /permission denied/);
		await assert.rejects(db.appPool.query("DELETE FROM user_leases"), /permission denied/);
		await assert.rejects(claimLease(db.appPool, await newUser(), A, 999_999), /ttl out of range/);
	});

	it("deleting the user deletes the lease", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		await db.ownerPool.query(`DELETE FROM "user" WHERE id = $1`, [user]);
		assert.equal(await lookupLease(db.appPool, user), null);
	});
});

describe("the write fence", () => {
	const fenceA = createLeaseFence(() => A);

	it("passes for the holder at its epoch and rejects a stale epoch with LeaseLostError", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		await db.asUser(user, (client) => fenceA(client, user, 1));
		await expire(user);
		await claimLease(db.appPool, user, B);
		const lost: Array<[string, number]> = [];
		const fence = createLeaseFence(() => A, (u, e) => lost.push([u, e]));
		await assert.rejects(db.asUser(user, (client) => fence(client, user, 1)), (error: unknown) => error instanceof LeaseLostError && error.userId === user);
		await tick();
		assert.deepEqual(lost, [[user, 1]]);
	});

	it("refuses to run outside the user's transaction (app.user_id unset or another user)", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		const client = await db.appPool.connect();
		try {
			await assert.rejects(fenceA(client, user, 1), /outside the user's transaction/);
		} finally {
			client.release();
		}
		await assert.rejects(db.asUser("someone-else", (c) => fenceA(c, user, 1)), /outside the user's transaction/);
	});

	it("a stale-epoch write is rejected and its rows never land", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		await db.asUser(user, (c) => c.query("INSERT INTO user_deks (user_id, kek_version, wrapped_dek) VALUES ($1, 1, $2)", [user, Buffer.alloc(4)]));
		await expire(user);
		await claimLease(db.appPool, user, B);
		await assert.rejects(db.asUser(user, async (c) => {
			await fenceA(c, user, 1);
			await c.query("UPDATE user_deks SET kek_version = 99 WHERE user_id = $1", [user]);
		}), LeaseLostError);
		const row = await db.asUser(user, (c) => c.query("SELECT kek_version FROM user_deks"));
		assert.equal(row.rows[0].kek_version, 1);
	});

	it("holds the lease row FOR SHARE: a takeover waits for the fenced transaction to commit", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, A);
		await expire(user);
		const client = await db.appPool.connect();
		await client.query("BEGIN");
		await client.query("SELECT set_config('app.user_id', $1, true)", [user]);
		await fenceA(client, user, 1);
		let claimed = false;
		const takeover = claimLease(db.appPool, user, B).then((r) => { claimed = true; return r; });
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(claimed, false, "the claim waits on the row lock");
		await client.query("COMMIT");
		client.release();
		const result = await takeover;
		assert.equal(result.claimed, true);
		assert.equal(result.lease.epoch, 2);
	});
});

describe("the lease table", () => {
	let now = 0;
	const clock = () => now;
	beforeEach(() => { now = 0; });

	it("self-fences when the last successful renewal is older than 20 s", async () => {
		const user = await newUser();
		const table = new LeaseTable({ db: () => db.appPool, identity: () => A, clock });
		assert.equal((await table.claim(user)).claimed, true);
		now = 20_000;
		assert.ok(table.fresh(user));
		now = 20_001;
		assert.equal(table.fresh(user), undefined);
		assert.equal(table.selfFenced(user), true);
		await table.renewAll();
		assert.ok(table.fresh(user), "a successful renewal unfences");
	});

	it("a failed renewal drops users past the 20 s self-fence, keeps the others", async () => {
		const [u1, u2] = [await newUser(), await newUser()];
		let broken = false;
		const lost: string[] = [];
		const table = new LeaseTable({
			db: () => (broken ? { query: () => Promise.reject(new Error("db down")) } : db.appPool) as never,
			identity: () => A,
			clock,
			onLost: (u) => lost.push(u),
		});
		await table.claim(u1);
		now = 15_000;
		await table.claim(u2);
		broken = true;
		now = 21_000;
		const log = console.error;
		console.error = () => {};
		try { await table.renewAll(); } finally { console.error = log; }
		assert.deepEqual(lost, [u1]);
		assert.ok(table.held.has(u2));
	});

	it("a refused renewal (another machine took the expired lease) loses the user", async () => {
		const user = await newUser();
		const lost: Array<[string, number]> = [];
		const table = new LeaseTable({ db: () => db.appPool, identity: () => A, clock, onLost: (u, e) => lost.push([u, e]) });
		await table.claim(user);
		await expire(user);
		await claimLease(db.appPool, user, B);
		await table.renewAll();
		assert.deepEqual(lost, [[user, 1]]);
		assert.equal(table.held.has(user), false);
	});

	it("caches a foreign owner for 5 s, never past the lease expiry, and drops it on invalidate", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, B);
		const table = new LeaseTable({ db: () => db.appPool, identity: () => A, clock });
		await table.lookup(user);
		assert.equal(table.cachedOwner(user)?.machineId, "machine-b");
		now = 4_999;
		assert.ok(table.cachedOwner(user));
		now = 5_000;
		assert.equal(table.cachedOwner(user), undefined);

		now = 0;
		await db.ownerPool.query("UPDATE user_leases SET expires_at = now() + interval '2 seconds' WHERE user_id = $1", [user]);
		await table.lookup(user);
		now = 2_100;
		assert.equal(table.cachedOwner(user), undefined, "expired with the lease");

		now = 0;
		await table.lookup(user);
		table.invalidate(user);
		assert.equal(table.cachedOwner(user), undefined);
	});
});

describe("ensureOwnership", () => {
	let now = 0;
	const loads: string[] = [];
	const disposed: string[] = [];
	const flushed: string[] = [];
	const recovered: UserContext[] = [];
	let busy = new Set<string>();

	function fakeData(userId: string): UserData {
		return {
			stores: {} as Stores,
			scratchDir: "/nonexistent",
			async flush() { flushed.push(userId); },
			async dispose() { disposed.push(userId); },
		};
	}
	const req = (headers: Record<string, string> = {}) => new Request("http://app.test/api/chats", { headers });

	beforeEach(() => {
		now = 0;
		loads.length = disposed.length = flushed.length = recovered.length = 0;
		busy = new Set();
		configureUserDataLoader(async (userId) => {
			loads.push(userId);
			return fakeData(userId);
		});
		configureOwnershipForTests({
			db: () => db.appPool,
			identity: () => A,
			clock: () => now,
			recover: async (ctx) => {
				assert.deepEqual(currentUser(), ctx, "recovery runs inside runAsUser");
				recovered.push(ctx);
			},
			turnsRunning: async (userId) => busy.has(userId),
			jobsRunning: async () => false,
		});
	});
	afterEach(() => {
		for (const userId of [...leaseTable().held.keys(), ...loads]) unregisterUserData(userId);
		configureUserDataLoader(undefined);
		resetShutdownStateForTests();
		delete process.env.ORBITUTOR_MAX_LOADED_USERS;
	});

	it("claims a free lease, loads the user once, reports user-load timing and the instance", async () => {
		const user = await newUser();
		const first = await ensureOwnership(user, req(), { sessionId: "s1" });
		assert.equal(first.kind, "owner");
		if (first.kind !== "owner") return;
		assert.equal(first.epoch, 1);
		assert.match(first.headers.get("server-timing") ?? "", /^user-load;dur=\d+(\.\d+)?$/);
		assert.equal(first.headers.get("x-orbitutor-instance"), "machine-a");
		assert.equal(first.data, getLoadedUserData(user));
		assert.equal(heldEpoch(user), 1);
		await tick();
		assert.deepEqual(recovered, [{ userId: user, sessionId: "s1", epoch: 1 }]);

		const second = await ensureOwnership(user, req());
		assert.equal(second.kind, "owner");
		if (second.kind === "owner") assert.equal(second.headers.get("server-timing"), null, "only the claiming request carries the load span");
		assert.deepEqual(loads, [user]);

		const response = withOwnerHeaders(new Response("ok", { headers: { "Server-Timing": "app;dur=1" } }), first);
		assert.equal(response.headers.get("x-orbitutor-instance"), "machine-a");
		assert.match(response.headers.get("server-timing") ?? "", /app;dur=1, user-load;dur=/);
		const redirect = withOwnerHeaders(Response.redirect("http://app.test/x", 302), first);
		assert.equal(redirect.headers.get("x-orbitutor-instance"), "machine-a");
	});

	it("concurrent first requests share one claim and one load", async () => {
		const user = await newUser();
		const results = await Promise.all([ensureOwnership(user, req()), ensureOwnership(user, req()), ensureOwnership(user, req())]);
		assert.deepEqual(results.map((r) => r.kind === "owner" && r.epoch), [1, 1, 1]);
		assert.deepEqual(loads, [user]);
	});

	it("replays to the live owner with the binding header, at most once", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, B);
		const result = await ensureOwnership(user, req());
		assert.equal(result.kind, "response");
		if (result.kind !== "response") return;
		assert.equal(result.response.headers.get("fly-replay"), "instance=machine-b;timeout=5s;fallback=force_self");
		assert.deepEqual(loads, []);

		const again = await ensureOwnership(user, req({ "fly-replay-src": "instance=machine-b;region=e2e;t=1" }));
		assert.equal(again.kind, "response");
		if (again.kind !== "response") return;
		assert.equal(again.response.status, 503);
		assert.equal(again.response.headers.get("retry-after"), "2");
		assert.equal(again.response.headers.get("fly-replay"), null, "never replays a replayed request");
	});

	it("the owner cache answers for 5 s; fly-replay-src / fly-replay-failed re-read uncached and claim an expired lease", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, B);
		assert.equal((await ensureOwnership(user, req())).kind, "response");
		await releaseLeases(db.appPool, B, [{ userId: user, epoch: 1 }]);

		const cached = await ensureOwnership(user, req());
		assert.equal(cached.kind === "response" && cached.response.headers.get("fly-replay"), "instance=machine-b;timeout=5s;fallback=force_self", "served from the cache");

		const failed = await ensureOwnership(user, req({ "fly-replay-failed": "instance=machine-b;reason=no_candidate" }));
		assert.equal(failed.kind, "owner");
		assert.equal(failed.kind === "owner" && failed.epoch, 2);
	});

	it("the cache expires after 5 s without any replay header", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, B);
		await ensureOwnership(user, req());
		await expire(user);
		now = 5_000;
		const result = await ensureOwnership(user, req());
		assert.equal(result.kind, "owner");
	});

	it("fly-replay-failed against a live foreign lease is a 503 Retry-After: 2", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, B);
		const result = await ensureOwnership(user, req({ "fly-replay-failed": "instance=machine-b;reason=no_candidate" }));
		assert.equal(result.kind === "response" && result.response.status, 503);
		assert.equal(result.kind === "response" && result.response.headers.get("retry-after"), "2");
		assert.deepEqual(result.kind === "response" && await result.response.json(), { error: "OrbiTutor is busy. Retrying…" });
	});

	it("a lease of this machine from an earlier boot is taken over at once", async () => {
		const user = await newUser();
		await claimLease(db.appPool, user, { machineId: A.machineId, bootId: "previous-boot" });
		const result = await ensureOwnership(user, req());
		assert.equal(result.kind === "owner" && result.epoch, 2);
		assert.equal((await lookupLease(db.appPool, user))?.bootId, "boot-a1");
	});

	it("self-fenced after 20 s without renewal: stops serving the old copy, re-claims with a new epoch and reloads", async () => {
		const user = await newUser();
		await ensureOwnership(user, req());
		now = 20_001;
		const result = await ensureOwnership(user, req());
		assert.equal(result.kind === "owner" && result.epoch, 2);
		assert.deepEqual(loads, [user, user]);
		assert.deepEqual(disposed, [user]);
		assert.deepEqual(flushed, [user], "the old copy is flushed before the new epoch");
	});

	it("a lost lease (stale fence) drops the user's cache and tells the listeners", async () => {
		const user = await newUser();
		const lostUsers: string[] = [];
		const off = onLeaseLost((u) => lostUsers.push(u));
		await ensureOwnership(user, req());
		await expire(user);
		await claimLease(db.appPool, user, B);
		await handleLeaseLost(user, 1);
		off();
		assert.deepEqual(lostUsers, [user]);
		assert.deepEqual(disposed, [user]);
		assert.deepEqual(flushed, [], "nothing is flushed under a lost lease");
		assert.throws(() => getLoadedUserData(user), /not loaded/);
		const next = await ensureOwnership(user, req());
		assert.equal(next.kind === "response" && next.response.headers.get("fly-replay"), "instance=machine-b;timeout=5s;fallback=force_self");
	});

	it("a stale lease-lost signal does not drop a newer claim", async () => {
		const user = await newUser();
		await ensureOwnership(user, req());
		now = 20_001;
		await ensureOwnership(user, req()); // epoch 2
		await handleLeaseLost(user, 1);
		assert.equal(heldEpoch(user), 2);
		assert.ok(getLoadedUserData(user));
	});

	it("routeToOwner (proxy.ts) replays for a foreign owner and passes otherwise, never claiming", async () => {
		const mine = await newUser();
		const theirs = await newUser();
		const free = await newUser();
		await ensureOwnership(mine, req());
		await claimLease(db.appPool, theirs, B);
		assert.equal(await routeToOwner(mine, req()), null);
		assert.equal((await routeToOwner(theirs, req()))?.headers.get("fly-replay"), "instance=machine-b;timeout=5s;fallback=force_self");
		assert.equal(await routeToOwner(free, req()), null);
		assert.equal(await lookupLease(db.appPool, free), null, "no claim from the proxy");
		assert.equal(await routeToOwner(theirs, req({ "fly-replay-src": "instance=machine-b" })), null);
	});

	it("at the loaded-user cap, the least recently active idle user is evicted (flushed, lease released)", async () => {
		process.env.ORBITUTOR_MAX_LOADED_USERS = "1";
		const [u1, u2] = [await newUser(), await newUser()];
		await ensureOwnership(u1, req());
		now = 1_000;
		const second = await ensureOwnership(u2, req());
		assert.equal(second.kind, "owner");
		assert.deepEqual(flushed, [u1]);
		assert.deepEqual(disposed, [u1]);
		assert.equal((await lookupLease(db.appPool, u1))?.live, false, "released at once");
		assert.equal(leaseTable().held.has(u1), false);
	});

	it("at the cap with every user busy, the claim is refused with 503", async () => {
		process.env.ORBITUTOR_MAX_LOADED_USERS = "1";
		const [u1, u2] = [await newUser(), await newUser()];
		await ensureOwnership(u1, req());
		busy.add(u1);
		const result = await ensureOwnership(u2, req());
		assert.equal(result.kind === "response" && result.response.status, 503);
		assert.deepEqual(result.kind === "response" && await result.response.json(), { error: "OrbiTutor is busy. Retrying…" });
		assert.equal(await lookupLease(db.appPool, u2), null, "nothing claimed");
	});

	it("while draining, users already owned are served and no new user is claimed", async () => {
		const [owned, fresh] = [await newUser(), await newUser()];
		await ensureOwnership(owned, req());
		const empty: MachineControl = {
			clock: () => now, loadedUsers: () => [], turnsRunning: async () => false, jobsRunning: async () => false,
			flush: async () => {}, release: async () => {}, stopRenewing: () => {}, dispose: async () => {}, evict: async () => {}, sleep: async () => {},
		};
		await drainMachine(empty, { turnWaitMs: 0 });
		assert.equal((await ensureOwnership(owned, req())).kind, "owner");
		const refused = await ensureOwnership(fresh, req());
		assert.equal(refused.kind === "response" && refused.response.status, 503);
		assert.equal(await lookupLease(db.appPool, fresh), null);
	});
});
