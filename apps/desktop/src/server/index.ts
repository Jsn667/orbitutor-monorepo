/**
 * The desktop's own server barrel: the desktop-only modules app/ may use
 * (the shared ones come from @orbitutor/server/server/index.ts).
 */
export { claudeCodeInstallationResponse } from "./claude-code.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse } from "./web-subscription-http.ts";
