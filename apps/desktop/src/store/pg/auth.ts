/**
 * Placeholder for WS4's hosted key stores (`pgAuthModule`, providing
 * authStore and customAuthStore over envelope-encrypted user_secrets):
 * this branch (WS2a) composes it in user-data-loader.ts, WS4 ships the
 * implementation. Until then both members fail closed.
 */
import type { Stores } from "../../server/hosted/active-stores.ts";
import type { PgAdapterModule } from "./types.ts";
import { unavailableModule } from "./unavailable.ts";

export const pgAuthModule: PgAdapterModule<Pick<Stores, "authStore" | "customAuthStore">, unknown> = unavailableModule(["authStore", "customAuthStore"], "WS4 auth.ts");
