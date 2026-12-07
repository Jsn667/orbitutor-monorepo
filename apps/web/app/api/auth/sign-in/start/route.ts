/** The sign-in page's no-JS form target (server/sign-in-start.ts).
 * Public by design, like the Better Auth catch-all next to it. */
import { handleSignInStart } from "../../../../../server/index.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return handleSignInStart(request);
}
