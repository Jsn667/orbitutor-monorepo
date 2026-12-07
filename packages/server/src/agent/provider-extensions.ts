import type { Provider } from "@earendil-works/pi-ai";
import { CLAUDE_CODE_PROVIDER } from "@orbitutor/core/contracts/claude-code";

/**
 * Model providers an app adds to the shared engine (restructure stream C).
 * The desktop registers the Claude Code CLI provider at boot; an app that
 * registers none (the web app) has no such provider.
 *
 * An extension provider has no API key: it is usable when the app says so
 * (`available`: explicit opt-in plus installation, never authentication
 * readiness), consulted at admission like a key check.
 *
 * Anchored on globalThis: Next compiles route modules separately.
 */
export interface ProviderExtension {
	/** The pi provider added to the shared Models collection (its id is the logical provider id). */
	provider: Provider;
	/** Fresh admission availability; read per admission, never cached. */
	available(): boolean;
}

/** Provider ids that only exist as an app extension. Unregistered, they are
 * unavailable (never "keyless, present by definition"). */
const EXTENSION_PROVIDER_IDS: readonly string[] = [CLAUDE_CODE_PROVIDER];

const KEY = Symbol.for("orbitutor.provider-extensions");
const global = globalThis as typeof globalThis & { [KEY]?: Map<string, ProviderExtension> };
function registry(): Map<string, ProviderExtension> {
	return global[KEY] ??= new Map();
}

/** Register (or replace) a provider extension. Call at boot, before the first model use. */
export function registerProviderExtension(extension: ProviderExtension): void {
	registry().set(extension.provider.id, extension);
}

/** The registered extensions, in registration order. */
export function providerExtensions(): readonly ProviderExtension[] {
	return [...registry().values()];
}

/** True for a provider that only an app extension supplies. */
export function isExtensionProvider(id: string): boolean {
	return registry().has(id) || EXTENSION_PROVIDER_IDS.includes(id);
}

/** Whether an extension provider is usable now; false when no app registered it. */
export function extensionProviderAvailable(id: string): boolean {
	return registry().get(id)?.available() ?? false;
}
