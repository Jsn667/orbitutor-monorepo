import { subscriptionBrowserResponse } from "@/src/server/index.ts";
import { mount } from "../../../../server/mount.ts";

/** Desktop-only route: the one-use subscription sign-in navigation. */
export const GET = mount(subscriptionBrowserResponse);
export const POST = mount(subscriptionBrowserResponse);
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
