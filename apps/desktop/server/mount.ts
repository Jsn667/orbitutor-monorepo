/** How the desktop mounts @orbitutor/server's handlers (generated
 * app/api/** route files): as they are. The desktop API policy is enforced
 * by proxy.ts (desktop-access); there is no user. */
export const mount = <H>(handler: H): H => handler;
