/**
 * Fail-closed stand-ins for Stores members whose hosted adapter is not part of
 * this build: every method call throws, so hosted mode never falls back to
 * shared or empty state.
 */
import type { Stores } from "../../server/hosted/active-stores.ts";
import type { PgAdapterModule } from "./types.ts";

export function unavailableStores<K extends keyof Stores>(members: readonly K[], owner: string): Pick<Stores, K> {
	const out = {} as Pick<Stores, K>;
	for (const member of members) {
		out[member] = new Proxy({}, {
			get: (_target, method) => () => { throw new Error(`Hosted ${member}.${String(method)} is unavailable: its Postgres adapter (${owner}) is not installed`); },
		}) as Stores[K];
	}
	return out;
}

/** A module that loads nothing and provides fail-closed members. */
export function unavailableModule<K extends keyof Stores>(members: readonly K[], owner: string): PgAdapterModule<Pick<Stores, K>, null> {
	return {
		async load() { return null; },
		create() { return unavailableStores(members, owner); },
	};
}
