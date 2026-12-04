/**
 * The learner's API keys on this phone (issue 12 E). They are in the Keychain
 * (this device only), by the desktop's names (for example GEMINI_API_KEY). The
 * screens get only a masked form.
 */
import * as SecureStore from "expo-secure-store";

const KEY = "lh.keys.v1";
const OPTIONS: SecureStore.SecureStoreOptions = {
	keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

type Keys = Record<string, string>;

async function read(): Promise<Keys> {
	const raw = await SecureStore.getItemAsync(KEY, OPTIONS);
	if (raw === null) return {};
	const value: unknown = JSON.parse(raw);
	return value && typeof value === "object" ? (value as Keys) : {};
}

/** One change at a time, so two saves cannot lose a key. */
let last: Promise<unknown> = Promise.resolve();
function change(edit: (keys: Keys) => void): Promise<void> {
	const next = last.then(async () => {
		const keys = await read();
		edit(keys);
		await SecureStore.setItemAsync(KEY, JSON.stringify(keys), OPTIONS);
	});
	last = next.catch(() => {});
	return next;
}

export const providerKeys = {
	async get(name: string): Promise<string | null> {
		return (await read())[name] ?? null;
	},
	/** The saved keys as the desktop shows them: "…ab12 · 64 chars". */
	async masked(): Promise<Record<string, string>> {
		return Object.fromEntries(
			Object.entries(await read()).map(([name, key]) => [
				name,
				`…${key.length > 8 ? key.slice(-4) : ""} · ${key.length} chars`,
			]),
		);
	},
	set: (name: string, key: string) => change((keys) => void (keys[name] = key)),
	remove: (name: string) => change((keys) => void delete keys[name]),
};
