import { redirect } from "next/navigation";
import { noLoginEnabled, signInButtons } from "../../server/index.ts";
import { LhMark } from "@orbitutor/ui/components/lh-mark.tsx";
import { SignInButton } from "./sign-in-button";

export const dynamic = "force-dynamic";

/** PROVISIONAL copy (WS10 report, open question). The tagline is the app's
 * existing metadata description. */
const SIGN_IN_COPY = {
	title: "OrbiTutor",
	tagline: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
	noProviders: "Sign-in is not available right now.",
	failed: "Sign-in failed. Try again.",
} as const;

/** Hosted sign-in (WS1 logic, WS10 visuals): one server-rendered button per
 * enabled provider (AUTH_PROVIDERS), in a centered card that follows the
 * theme tokens (light and dark). The buttons are plain forms: they work
 * before hydration. In no-login mode (server/no-login.ts) there is nothing
 * to sign in to: it sends the browser into the app. */
export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	if (noLoginEnabled()) redirect("/chat/new");
	const providers = signInButtons();
	// Better Auth's errorCallbackURL and the form route's failure add ?error=….
	const failed = (await searchParams).error !== undefined;
	return (
		<div className="flex min-h-dvh items-center justify-center bg-background px-4 py-12">
			<div className="flex w-full max-w-sm flex-col items-center gap-8" data-testid="sign-in">
				<div className="flex flex-col items-center gap-3 text-center">
					<LhMark className="size-12" />
					<h1 className="font-title text-3xl tracking-tight">{SIGN_IN_COPY.title}</h1>
					<p className="text-sm text-muted-foreground">{SIGN_IN_COPY.tagline}</p>
				</div>
				<div className="flex w-full flex-col gap-3 rounded-xl border bg-card p-5 shadow-sm">
					{providers.length > 0
						? providers.map((p) => <SignInButton key={p.id} id={p.id} name={p.name} />)
						: <p role="status" className="text-center text-sm text-muted-foreground">{SIGN_IN_COPY.noProviders}</p>}
					{failed && providers.length > 0 ? <p role="alert" className="text-center text-xs text-error">{SIGN_IN_COPY.failed}</p> : null}
				</div>
			</div>
		</div>
	);
}
