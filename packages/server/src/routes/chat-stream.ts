import { chatStore } from "#server/store/chats.ts";

/** GET /api/chats/[id]/stream (spike): an SSE stream with dynamic params —
 * replays the record's messages as `data:` frames, pings, then [DONE]. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const chat = /^[A-Za-z0-9_-]+$/.test(id) ? chatStore.getChat(id) : null;
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "chat", id: chat.id, title: chat.title })}\n\n`));
			for (let i = 0; i < 3; i++) {
				await new Promise((r) => setTimeout(r, 50));
				controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "tick", i })}\n\n`));
			}
			controller.enqueue(encoder.encode("data: [DONE]\n\n"));
			controller.close();
		},
	});
	return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}
