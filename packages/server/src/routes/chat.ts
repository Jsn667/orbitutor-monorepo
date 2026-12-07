import { drainRefusal, handleChatRequest } from "#server/server/index.ts";

export async function POST(req: Request) {
	// Hosted: a draining machine starts no new turn (503, Retry-After).
	const draining = drainRefusal();
	if (draining) return draining;
	return handleChatRequest(req);
}
