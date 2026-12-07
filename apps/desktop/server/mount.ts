import { withUser } from "../src/server/hosted/with-user.ts";

/** How the desktop mounts @orbitutor/server's handlers (the generated
 * app/api/** route files): wrapped in withUser, exactly as each route file
 * did before the handlers moved into the package. On the desktop
 * (ORBITUTOR_HOSTED unset) withUser calls the handler as it is; the desktop
 * API policy is enforced by proxy.ts (desktop-access). */
export const mount = withUser;
