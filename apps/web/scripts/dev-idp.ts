/**
 * `npm run hosted:dev-idp`: a local stand-in for Google sign-in, so the web
 * app can be tried in a browser without creating an OAuth client. It runs the
 * e2e harness's mock OpenID Connect provider (oauth2-mock-server) on a fixed
 * port and signs every login in as one dev user, with no login screen.
 *
 * Add the printed variables to apps/desktop/.env.hosted.local, then run
 * `npm run dev:hosted -w orbitutor`. Test-only: the app refuses the
 * mock-oidc provider unless ORBITUTOR_E2E=1 and NODE_ENV is not production.
 *
 * Env: DEV_IDP_PORT (default 54330), DEV_USER_EMAIL, DEV_USER_NAME.
 * Stop with Ctrl-C.
 */
import { startMockOidc, type MockUser } from "../e2e/stack/mock-oidc.ts";
import { MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from "../e2e/contracts.ts";

const port = Number(process.env.DEV_IDP_PORT ?? 54330);
const email = process.env.DEV_USER_EMAIL ?? "dev@orbitutor.test";
const user: MockUser = { sub: `dev-${email}`, email, name: process.env.DEV_USER_NAME ?? "Dev User", email_verified: true };

const idp = await startMockOidc({ users: [user], host: "127.0.0.1", port });

console.log(`Mock sign-in provider running at ${idp.issuer}; every login signs in as ${email}.

Add to apps/desktop/.env.hosted.local:

ORBITUTOR_E2E=1
AUTH_PROVIDERS=mock-oidc
MOCK_OIDC_ISSUER=${idp.issuer}
MOCK_OIDC_CLIENT_ID=${MOCK_CLIENT_ID}
MOCK_OIDC_CLIENT_SECRET=${MOCK_CLIENT_SECRET}

Stop with Ctrl-C.`);

const stop = () => void idp.stop().finally(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
