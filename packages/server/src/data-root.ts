import path from "node:path";

/**
 * Seam (spike WS20): where the chat records of the current request live.
 * Default (desktop): LH_DATA_DIR/chats, or ./data/chats. An app replaces it
 * at boot (the web app: the signed-in user's folder). This is the pattern
 * for every `isHosted()` branch: a desktop default in the shared package,
 * replaced by the app that needs something else, never a mode check.
 */
type Resolver = () => string;

const defaultChatsDir: Resolver = () =>
	path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR ?? "data"), "chats");

const KEY = Symbol.for("orbitutor.server.chatsDir");
const slot = globalThis as unknown as { [KEY]?: Resolver };

export function configureChatsDir(resolver: Resolver): void {
	slot[KEY] = resolver;
}

export function chatsDir(): string {
	return (slot[KEY] ?? defaultChatsDir)();
}
