import { withUser } from "./user.ts";

/** How this app mounts @orbitutor/server's handlers (used by the generated
 * app/api/** route files): every shared route runs as the signed-in user. */
export const mount = withUser;
