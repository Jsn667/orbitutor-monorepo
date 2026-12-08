/** Any route handler shape: `()`, `(request)`, `(request, context)`. */
type RouteHandler = (...args: any[]) => Response | Promise<Response>;

/** How the desktop mounts @orbitutor/server's handlers (the generated
 * app/api/** route files) and its own routes: as they are. The desktop API
 * policy is enforced by proxy.ts (desktop-access). */
export function mount<H extends RouteHandler>(handler: H): H {
	return handler;
}
