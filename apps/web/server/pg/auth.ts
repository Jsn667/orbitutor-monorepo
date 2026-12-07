/**
 * The hosted AuthStore + custom-endpoint auth pair over Postgres (WS4).
 *
 * Rows: `user_deks(user_id, kek_version, wrapped_dek)` holds the user's data
 * key (DEK) wrapped by the KEK ring; `user_secrets(user_id, name, ciphertext,
 * nonce)` holds every auth var encrypted with that DEK
 * (src/server/hosted/crypto.ts). Nothing else is stored, so a database dump
 * holds no key in plaintext.
 *
 * `load` decrypts every secret into the in-memory snapshot (the only place
 * plaintext lives); the stores serve reads from it synchronously, like the
 * desktop's auth.json adapter (src/store/auth.ts), with the same method names
 * and the same custom-pair rules. Every mutation updates the snapshot, then
 * encrypts and enqueues an ordered PgWrite; the DEK is created (and its row
 * enqueued) with the user's first secret.
 */
import type pg from "pg";
import type { AuthStore } from "@orbitutor/core/ports";
import { CUSTOM_PROVIDER } from "@orbitutor/core/auth-keys";
import { CUSTOM_AUTH_BINDING, parseCustomAuthBinding, type CustomAuthBinding } from "@orbitutor/core/custom-provider-auth";
import { createDek, decryptSecret, encryptSecret, loadKekRing, unwrapDek, wrapDek, type KekRing } from "../../server/hosted/crypto.ts";
import type { Stores } from "../../server/hosted/active-stores.ts";
import type { AdapterContext, PgAdapterModule } from "./types.ts";

/** What this module provides of the user's `Stores`. */
export type PgAuthStores = Pick<Stores, "authStore" | "customAuthStore">;

/** The decrypted state of one user (memory only). */
export interface PgAuthSnapshot {
	/** Every auth var by name (ordinary keys and the custom pair). */
	vars: Map<string, string>;
	/** The user's plaintext DEK, or undefined before their first secret. */
	dek: Buffer | undefined;
}

const ringGlobal = globalThis as typeof globalThis & { __lhHostedKekRing?: KekRing };

/** The process KEK ring from `ORBITUTOR_KEK_V<n>` / `ORBITUTOR_KEK_ACTIVE`, built once. */
export function hostedKekRing(): KekRing {
	return ringGlobal.__lhHostedKekRing ??= loadKekRing(process.env);
}

function assertOrdinaryVar(name: string): void {
	if (name === CUSTOM_AUTH_BINDING || name === CUSTOM_PROVIDER.envVar) throw new Error("Use the custom endpoint editor");
}

/** Build the module over a KEK ring source (tests pass their own ring). */
export function createPgAuthModule(ring: () => KekRing = hostedKekRing): PgAdapterModule<PgAuthStores, PgAuthSnapshot> {
	return {
		async load(client: pg.PoolClient, userId: string): Promise<PgAuthSnapshot> {
			const deks = await client.query<{ kek_version: number; wrapped_dek: Buffer }>(
				"SELECT kek_version, wrapped_dek FROM user_deks WHERE user_id = $1",
				[userId],
			);
			const rows = await client.query<{ name: string; ciphertext: Buffer; nonce: Buffer }>(
				"SELECT name, ciphertext, nonce FROM user_secrets WHERE user_id = $1",
				[userId],
			);
			const stored = deks.rows[0];
			if (!stored) {
				if (rows.rows.length > 0) throw new Error("User secrets exist without a data key");
				return { vars: new Map(), dek: undefined };
			}
			const dek = unwrapDek(ring(), stored.wrapped_dek, stored.kek_version, userId);
			const vars = new Map<string, string>();
			for (const row of rows.rows) vars.set(row.name, decryptSecret(dek, userId, row.name, row));
			return { vars, dek };
		},

		create(snapshot: PgAuthSnapshot, ctx: AdapterContext): PgAuthStores {
			const { vars } = snapshot;
			const { userId, queue } = ctx;

			/** The DEK, creating it (and queueing its row) on first use. */
			function dek(): Buffer {
				if (snapshot.dek) return snapshot.dek;
				const created = createDek();
				const wrapped = wrapDek(ring(), created, userId);
				snapshot.dek = created;
				queue.enqueue(async (client) => {
					await client.query(
						"INSERT INTO user_deks (user_id, kek_version, wrapped_dek) VALUES ($1, $2, $3)",
						[userId, wrapped.kekVersion, wrapped.wrapped],
					);
				});
				return created;
			}

			/** Encrypt now (no plaintext is kept in the queued closure). */
			function upsert(name: string, value: string): (client: pg.PoolClient) => Promise<void> {
				const { ciphertext, nonce } = encryptSecret(dek(), userId, name, value);
				return async (client) => {
					await client.query(
						`INSERT INTO user_secrets (user_id, name, ciphertext, nonce) VALUES ($1, $2, $3, $4)
						 ON CONFLICT (user_id, name) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, nonce = EXCLUDED.nonce, updated_at = now()`,
						[userId, name, ciphertext, nonce],
					);
				};
			}

			function remove(name: string): (client: pg.PoolClient) => Promise<void> {
				return async (client) => {
					await client.query("DELETE FROM user_secrets WHERE user_id = $1 AND name = $2", [userId, name]);
				};
			}

			const authStore: AuthStore = {
				authVars() {
					return Object.fromEntries(vars);
				},
				setAuthVar(name, value) {
					assertOrdinaryVar(name);
					const write = upsert(name, value);
					vars.set(name, value);
					queue.enqueue(write);
				},
				deleteAuthVar(name) {
					assertOrdinaryVar(name);
					if (!vars.has(name)) return;
					vars.delete(name);
					queue.enqueue(remove(name));
				},
			};

			/** Same strictness as the desktop adapter: an invalid stored pair is never read as absent. */
			function readCustomVars(): { binding: string | undefined; key: string | undefined } {
				const binding = vars.get(CUSTOM_AUTH_BINDING);
				if (binding !== undefined && !parseCustomAuthBinding(binding)) throw new Error("Invalid custom authorization record");
				return { binding, key: vars.get(CUSTOM_PROVIDER.envVar) };
			}

			const customAuthStore: PgAuthStores["customAuthStore"] = {
				readCustomAuth() {
					const { binding, key } = readCustomVars();
					return { binding: parseCustomAuthBinding(binding), fileKey: () => key };
				},
				writeCustomAuth(binding: CustomAuthBinding | undefined, fileKey: string | undefined) {
					readCustomVars();
					if (binding && !parseCustomAuthBinding(JSON.stringify(binding))) throw new Error("Invalid custom authorization record");
					const writes: Array<(client: pg.PoolClient) => Promise<void>> = [];
					const bindingText = binding === undefined ? undefined : JSON.stringify(binding);
					// Encrypt both before touching memory, so a failure changes nothing.
					writes.push(fileKey === undefined ? remove(CUSTOM_PROVIDER.envVar) : upsert(CUSTOM_PROVIDER.envVar, fileKey));
					writes.push(bindingText === undefined ? remove(CUSTOM_AUTH_BINDING) : upsert(CUSTOM_AUTH_BINDING, bindingText));
					if (fileKey === undefined) vars.delete(CUSTOM_PROVIDER.envVar);
					else vars.set(CUSTOM_PROVIDER.envVar, fileKey);
					if (bindingText === undefined) vars.delete(CUSTOM_AUTH_BINDING);
					else vars.set(CUSTOM_AUTH_BINDING, bindingText);
					// One PgWrite: the pair commits in the same transaction.
					queue.enqueue(async (client) => {
						for (const write of writes) await write(client);
					});
				},
			};

			return { authStore, customAuthStore };
		},
	};
}

/** The hosted auth adapter (WS2a's composite loader imports this name). */
export const pgAuthModule: PgAdapterModule<PgAuthStores, PgAuthSnapshot> = createPgAuthModule();
