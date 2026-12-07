/** Better Auth: sign-in, OAuth callbacks, session, sign-out.
 * Public by design: not wrapped in withUser. */
import { hostedAuthHandler } from "../../../../server/index.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = hostedAuthHandler;
export const POST = hostedAuthHandler;
