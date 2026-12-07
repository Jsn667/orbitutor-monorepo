/** Better Auth (hosted mode only): sign-in, OAuth callbacks, session, sign-out.
 * Public by design: not wrapped in withUser. Absent on the desktop (404). */
import { hostedAuthHandler } from "../../../../src/server/hosted/index.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = hostedAuthHandler;
export const POST = hostedAuthHandler;
