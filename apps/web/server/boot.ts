import path from "node:path";
import { configureChatsDir } from "@orbitutor/server/data-root.ts";
import { requireUserId } from "./user.ts";

/** Node-only boot (instrumentation.ts imports it for the nodejs runtime). */
export function bootWeb(): void {
	const root = path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR ?? "data");
	// Fail closed: no user context throws (requireUserId), never a shared folder.
	configureChatsDir(() => path.join(/* turbopackIgnore: true */ root, "users", requireUserId(), "chats"));
}
