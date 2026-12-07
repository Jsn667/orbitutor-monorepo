import { claudeCodeInstallationResponse } from "@/src/server/index.ts";
import { mount } from "../../../server/mount.ts";

/** Desktop-only route (the Claude Code CLI): installation/version only; never
 * reads auth status or makes a model request. */
export const GET = mount(async function GET(request: Request) {
	return claudeCodeInstallationResponse(request);
});
