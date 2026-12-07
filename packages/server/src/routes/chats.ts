import { chatStore } from "#server/store/chats.ts";

/** GET/POST /api/chats (spike slice of apps/desktop/app/api/chats/route.ts):
 * plain handlers; the app mounting them adds its own wrapper (web: withUser). */
export async function GET(): Promise<Response> {
	return Response.json({ chats: chatStore.listChats() });
}

export async function POST(request: Request): Promise<Response> {
	const body = (await request.json().catch(() => ({}))) as { title?: unknown };
	const chat = chatStore.createChat(typeof body.title === "string" ? body.title : "Untitled session");
	return Response.json({ id: chat.id, title: chat.title });
}
