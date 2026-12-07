/** The sign-in page's no-JS form target (src/server/hosted/sign-in-start.ts).
 * Public by design, like the Better Auth catch-all next to it. 404 on the desktop. */
import { handleSignInStart } from "../../../../../src/server/hosted/index.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return handleSignInStart(request);
}
