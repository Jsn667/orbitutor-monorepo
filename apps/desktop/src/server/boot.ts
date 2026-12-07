/**
 * The desktop's boot (restructure stream C): everything the desktop installs
 * into the shared packages so they behave as the desktop app. Idempotent; run
 * by instrumentation.ts in every server process (and by the CLI scripts and
 * the tests that use a desktop-only provider or subscription), after
 * installDesktopBasics() (and, in hosted mode, the hosted hooks). Loading it
 * loads the stores, which read the data-folder environment and the hooks
 * once: set LH_DATA_DIR first.
 */
import { registerProviderExtension } from "@orbitutor/server/agent/provider-extensions.ts";
import { configureSubscriptionConnections } from "@orbitutor/server/agent/subscription-providers.ts";
import { createClaudeCodeProvider } from "../agent/claude-code/provider.ts";
import { streamClaudeCode } from "../agent/claude-code/stream.ts";
import { desktopSubscriptionConnections } from "../agent/subscription-connections.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";

export function bootDesktop(): void {
	// The Claude Code CLI as a model provider (docs/claude-code.md).
	registerProviderExtension({ provider: createClaudeCodeProvider(streamClaudeCode), available: claudeCodeAvailable });
	// The ChatGPT plan and native subscription logins as model providers.
	configureSubscriptionConnections(desktopSubscriptionConnections);
}
