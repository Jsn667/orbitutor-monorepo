import { withUser } from "./with-user.ts";

/** How this app mounts @orbitutor/server's handlers (the generated
 * app/api/** route files): every shared route runs as the signed-in user. */
export const mount = withUser;
