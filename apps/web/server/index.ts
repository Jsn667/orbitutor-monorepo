/**
 * The hosted surface app/ may import (the routes and server components of
 * the web app that this workspace still carries until restructure D2 moves
 * them to apps/web). Moved out of the server package's barrel by D1: the
 * package knows nothing about hosted mode.
 */
export { capabilityStates } from "./capabilities.ts";
export { isHosted } from "./mode.ts";
// The route wrapper, the sign-in page's provider list and the Better Auth
// route handler (WS1).
export { withUser } from "./with-user.ts";
export { signInButtons } from "./auth-providers.ts";
export { hostedAuthHandler } from "./auth-handler.ts";
export { handleSignInStart, SIGN_IN_START_PATH } from "./sign-in-start.ts";
// Server components (WS14): page reads as the signed-in user.
export { hostedSessionUser, optionalPageUser, withPageUser } from "./page-user.ts";
// Uploads (WS6): route-facing handlers.
export { handleFinalize, handlePresign, handleUploadPolicy } from "./uploads.ts";
export { handleFsUpload } from "./uploads-fs.ts";
// Account export and deletion (WS11).
export { handleAccountDelete, handleAccountExport } from "./account.ts";
// Health check (WS3): no auth, no database, no user data.
export { healthResponse } from "./shutdown.ts";
