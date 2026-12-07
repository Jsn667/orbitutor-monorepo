/**
 * The desktop's boot (restructure stream C): everything the desktop installs
 * into the shared packages so they behave as the desktop app. Idempotent; run
 * by instrumentation.ts in every server process (and by the CLI scripts and
 * the tests that use a desktop-only provider). Loading it loads the stores,
 * which read the data-folder environment once: set LH_DATA_DIR first.
 */
import { registerProviderExtension } from "@orbitutor/server/agent/provider-extensions.ts";
import { createClaudeCodeProvider } from "../agent/claude-code/provider.ts";
import { streamClaudeCode } from "../agent/claude-code/stream.ts";
import { installDesktopBasics } from "./basics.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";
// Installs the web/dev subscription owner as the shared subscription runtime
// (configureWebSubscriptionRuntime) when imported.
import "./web-subscriptions.ts";

export function bootDesktop(): void {
	installDesktopBasics();
	// The Claude Code CLI as a model provider (docs/claude-code.md).
	registerProviderExtension({ provider: createClaudeCodeProvider(streamClaudeCode), available: claudeCodeAvailable });
}
