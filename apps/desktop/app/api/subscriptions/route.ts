import { subscriptionControlsResponse } from "@/src/server/index.ts";
import { mount } from "../../../server/mount.ts";

/** Desktop-only route: the ChatGPT/subscription controls of the web/dev owner. */
export const GET = mount(subscriptionControlsResponse);
export const POST = mount(subscriptionControlsResponse);
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
