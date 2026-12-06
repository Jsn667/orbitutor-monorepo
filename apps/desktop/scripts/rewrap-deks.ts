/**
 * KEK rotation (WS4): re-wrap every user's data key with the active KEK.
 *
 * Rotation: add `ORBITUTOR_KEK_V<n+1>`, set `ORBITUTOR_KEK_ACTIVE=<n+1>`
 * (keep the old version set), run this, then drop the old variable once it
 * reports no failures. Only `user_deks` changes: secrets stay encrypted with
 * the same data keys, so `user_secrets` is never read or written.
 *
 * The database is injected (`DekRepository`, or any client with a pg-style
 * `query(text, params)` through `pgDekRepository`) so tests need no server.
 * The table has row-level security, so the client must connect as the owner
 * (migration) role, which RLS does not filter.
 *
 * CLI wiring is pending: `pg` is not a dependency of this app yet. Once WS0
 * adds it, a `main()` here builds the ring with
 * `loadKekRing(process.env)` and a `pg.Client` on `DATABASE_MIGRATION_URL`,
 * calls `rewrapDeks`, and exits non-zero when `failed` is not empty.
 */
import { type KekRing, unwrapDek, wrapDek, zeroize } from "../src/server/hosted/crypto.ts";

export type StoredDek = { userId: string; kekVersion: number; wrappedDek: Uint8Array };

export interface DekRepository {
	/** Every row whose `kek_version` differs from `activeVersion`. */
	listNotAt(activeVersion: number): Promise<StoredDek[]>;
	/** Replace a row only if it still holds `from`; resolves false when it changed meanwhile. */
	replace(from: StoredDek, to: { kekVersion: number; wrappedDek: Uint8Array }): Promise<boolean>;
}

export type RewrapResult = {
	/** Rows now wrapped by the active KEK. */
	rewrapped: number;
	/** Rows that changed between read and write (left as they are). */
	conflicts: string[];
	/** Rows that could not be unwrapped with the ring (missing old KEK or damaged row). */
	failed: string[];
};

export async function rewrapDeks(ring: KekRing, repo: DekRepository): Promise<RewrapResult> {
	const result: RewrapResult = { rewrapped: 0, conflicts: [], failed: [] };
	for (const row of await repo.listNotAt(ring.active)) {
		let dek: Buffer;
		try {
			dek = unwrapDek(ring, row.wrappedDek, row.kekVersion, row.userId);
		} catch {
			result.failed.push(row.userId);
			continue;
		}
		try {
			const next = wrapDek(ring, dek, row.userId);
			const replaced = await repo.replace(row, { kekVersion: next.kekVersion, wrappedDek: next.wrapped });
			if (replaced) result.rewrapped += 1;
			else result.conflicts.push(row.userId);
		} finally {
			zeroize(dek);
		}
	}
	return result;
}

/** The slice of a `pg` client this script uses. */
export interface QueryClient {
	query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

export function pgDekRepository(client: QueryClient): DekRepository {
	return {
		async listNotAt(activeVersion) {
			const { rows } = await client.query(
				"SELECT user_id, kek_version, wrapped_dek FROM user_deks WHERE kek_version <> $1 ORDER BY user_id",
				[activeVersion],
			);
			return rows.map((r) => ({
				userId: String(r.user_id),
				kekVersion: Number(r.kek_version),
				wrappedDek: r.wrapped_dek as Uint8Array,
			}));
		},
		async replace(from, to) {
			const { rowCount } = await client.query(
				"UPDATE user_deks SET kek_version = $1, wrapped_dek = $2 WHERE user_id = $3 AND kek_version = $4 AND wrapped_dek = $5",
				[to.kekVersion, Buffer.from(to.wrappedDek), from.userId, from.kekVersion, Buffer.from(from.wrappedDek)],
			);
			return rowCount === 1;
		},
	};
}
