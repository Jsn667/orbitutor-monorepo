import { redirect } from "next/navigation";

/** The web app lands in a new chat (PLAN, WS10): no home view. /chat/new shows
 *  home's due list and study days (the fact `newSessionIsHome`). */
export default function Page() {
	redirect("/chat/new");
}
