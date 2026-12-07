import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { chatStore } from "@orbitutor/server/store/chats.ts";
import { ChatListPage } from "@orbitutor/ui/pages/chat-list.tsx";
import { runAsUser, USER_COOKIE } from "../server/user.ts";

export const dynamic = "force-dynamic";

/** Thin page: server data (as the signed-in user) into a @orbitutor/ui page body. */
export default async function HomePage() {
	const user = (await cookies()).get(USER_COOKIE)?.value;
	if (!user) redirect("/sign-in");
	const chats = runAsUser(user, () => chatStore.listChats()).map((c) => ({ id: c.id, title: c.title }));
	return <ChatListPage initialChats={chats} />;
}
