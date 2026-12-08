import { redirect } from "next/navigation";

/** The web app lands in a new chat (PLAN, WS10): no home view. */
export default function Page() {
	redirect("/chat/new");
}
