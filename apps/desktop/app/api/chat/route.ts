import { withUser } from "@/src/server";
import { drainRefusal, handleChatRequest } from "@/src/server";

export const POST = withUser(async function POST(req: Request) {
	// Hosted: a draining machine starts no new turn (503, Retry-After).
	const draining = drainRefusal();
	if (draining) return draining;
	return handleChatRequest(req);
});
