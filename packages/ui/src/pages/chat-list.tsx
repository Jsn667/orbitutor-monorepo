"use client";
import { useEffect, useState } from "react";
import { Button } from "#ui/components/ui/button.tsx";
import { useAppFacts } from "#ui/providers.tsx";

interface ChatItem { id: string; title: string }

/** A page body (spike WS20): the app's page.tsx renders it with server data. */
export function ChatListPage({ initialChats }: { initialChats: ChatItem[] }) {
	const facts = useAppFacts();
	const [chats, setChats] = useState(initialChats);
	const [title, setTitle] = useState("");
	useEffect(() => setChats(initialChats), [initialChats]);
	async function create() {
		const res = await fetch("/api/chats", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });
		if (!res.ok) return;
		const list = (await (await fetch("/api/chats")).json()) as { chats: ChatItem[] };
		setChats(list.chats);
		setTitle("");
	}
	return (
		<main data-testid="chat-list-page" data-app={facts.app} className="mx-auto flex max-w-xl flex-col gap-4 p-8">
			<h1 className="text-2xl font-semibold">Sessions{facts.user ? ` for ${facts.user.name}` : ""}</h1>
			<div className="flex gap-2">
				<input className="flex-1 rounded-md border px-3 py-2" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New session title" />
				<Button onClick={create}>New session</Button>
			</div>
			<ul className="flex flex-col gap-1" data-testid="chat-list">
				{chats.map((c) => (
					<li key={c.id} className="rounded-md bg-slate-100 px-3 py-2">{c.title}</li>
				))}
			</ul>
		</main>
	);
}
