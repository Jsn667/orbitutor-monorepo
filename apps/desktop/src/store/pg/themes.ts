/**
 * Placeholder for WS2b's hosted adapter module of the same name: this branch
 * (WS2a) composes it in user-data-loader.ts, WS2b ships the implementation.
 * Until then the members fail closed.
 */
import type { Stores } from "../../server/hosted/active-stores.ts";
import type { PgAdapterModule } from "./types.ts";
import { unavailableModule } from "./unavailable.ts";

export const pgThemesModule: PgAdapterModule<Pick<Stores, "themeStore">, unknown> = unavailableModule(["themeStore"], "WS2b themes.ts");
