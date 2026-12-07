/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

import { stores as delegatingStores } from "./stores.ts";

export * from "./chat-handler.ts";
export * from "./events-stream.ts";
export * from "./chats.ts";
export * from "./graph.ts";
export * from "./source-organization.ts";
export * from "./source-deletion.ts";
export { NotesImportError } from "../agent/subagents/extraction.ts";
export { convertPdf } from "../agent/subagents/pdf-ops.ts";
export { joinPages } from "../agent/subagents/pdf-markdown.ts";
export * from "./commit-positions.ts";
export * from "./jobs.ts";
export { prepareSubmissionImages, prepareSubmissionImageChannels } from "./submission-images.ts";
export * from "./stores.ts";
export { refreshWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
export const { readRenderSettings, writeRenderSettings } = delegatingStores.renderSettingsStore;
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export const {
	settingsStore,
	promptOverrideStore: promptOverrides,
	themeStore,
} = delegatingStores;
export const { readSettings: readSettingsRecord, writeSettings: writeSettingsRecord } = delegatingStores.settingsStore;
export { defaultThemeBoot, readThemeBoot, type ThemeBoot } from "./theme-boot.ts";
export { capabilityStates } from "../../../../apps/desktop/src/server/hosted/capabilities.ts";
export { isValidSegmentPath } from "@orbitutor/core/prompt-segments";
// The canonical segment discovery/resolution lives in the agent layer
// (composition is an agent concern); the barrel re-exports it for the
// routes — server→agent is the lawful direction (chat-handler precedent).
export { effectivePromptSegments, allSegmentPaths, readPromptOverride } from "../agent/prompt-segments.ts";

// The auth/keys composition (auth-keys wave, 2026-09-19): the curated
// key catalog + the env-reflecting store behind GET/PUT/DELETE /api/keys.
// Importing this module runs the idempotent boot fill-gap — every consumer
// keeps its plain process.env reads (that seam is the point).
export * from "./keys.ts";
export * from "./search.ts";
export const { authStore } = delegatingStores;
export * from "./settings-body.ts";
export { fileAccessConfigurationError } from "./file-access.ts";
export * from "./turn-liveness.ts";
export * from "./turn-runs.ts";
export * from "./dismissal-park.ts";
export * from "./compaction.ts";
export { sideChats, createSideChatService, type SideChatService, type SideChatDeps, type SideStreamEvent } from "./side-chat.ts";
export { runPiTurn, piTurnResponse, type PiTurnHandle, type PiTurnSpec } from "./pi/ui-stream.ts";
export * from "./observability.ts";
export { abortPluginWorkerActivity } from "./plugin-worker-activity.ts";
export * from "./model-catalog.ts";
export { refreshModelCatalog } from "./remote-model-catalog.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse } from "./web-subscription-http.ts";
export { sessionCost } from "./pricing.ts";
export { initializePlugins, getPluginHost, getPluginAgentContributions, getPluginQuestionTypeResolver, pluginTransport } from "./plugins.ts";
export { createPluginDocumentRoute } from "./plugin-transport.ts";
export { pluginProblemAvailabilityOf, type ProblemTypeResolver } from "./plugin-problems.ts";
export { pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, preparePluginQuestionDismissal, type QuestionTypeResolver } from "./plugin-questions.ts";
export { claudeCodeInstallationResponse } from "./claude-code.ts";
// The custom endpoint module (registers into piModels() + probes for models).
// No import side effects; the boot sync lives in stores.ts.
export * from "./custom-provider.ts";
export { customProviderGet, customProviderMutation } from "./custom-provider-http.ts";
// Hosted mode (web app, WS1): the route wrapper, the sign-in page's provider
// list and the Better Auth route handler. Auth code loads only when hosted.
export { withUser } from "../../../../apps/desktop/src/server/hosted/with-user.ts";
// Hosted server components (WS14): page reads as the signed-in user.
export { hostedSessionUser, optionalPageUser, withPageUser } from "../../../../apps/desktop/src/server/hosted/page-user.ts";
export { turnStreamResponse } from "../../../../apps/desktop/src/server/hosted/sse.ts";
export { isHosted } from "../../../../apps/desktop/src/server/hosted/mode.ts";
// Hosted 404 for ids the signed-in user does not own (no existence leak).
export { foreignChatRefusal, foreignFolderRefusal } from "../../../../apps/desktop/src/server/hosted/foreign-ids.ts";
export { signInButtons } from "../../../../apps/desktop/src/server/hosted/auth-providers.ts";
export { hostedAuthHandler } from "../../../../apps/desktop/src/server/hosted/auth-handler.ts";
export { handleSignInStart, SIGN_IN_START_PATH } from "../../../../apps/desktop/src/server/hosted/sign-in-start.ts";
// Hosted uploads (web app, WS6): route-facing handlers.
export { handleFinalize, handlePresign, handleUploadPolicy, readReadyUploads } from "../../../../apps/desktop/src/server/hosted/uploads.ts";
export { handleFsUpload } from "../../../../apps/desktop/src/server/hosted/uploads-fs.ts";
// Hosted account export and deletion (web app, WS11).
export { handleAccountDelete, handleAccountExport } from "../../../../apps/desktop/src/server/hosted/account.ts";
// Hosted health check (WS3): no auth, no database, no user data.
export { drainRefusal, healthResponse } from "../../../../apps/desktop/src/server/hosted/shutdown.ts";
