import { SIGN_IN_START_PATH } from "@orbitutor/server/server/index.ts";

/** Starts the OAuth flow with a plain HTML form, so a click works before
 * hydration and without JS: the server route asks Better Auth for the
 * provider's authorize URL (state + PKCE stored server-side) and redirects
 * there. The callback lands on /chat/new; a failed start or callback comes
 * back to /sign-in?error=…. */
export function SignInButton({ id, name }: { id: string; name: string }) {
	return (
		<form method="post" action={SIGN_IN_START_PATH}>
			<input type="hidden" name="provider" value={id} />
			<input type="hidden" name="callbackURL" value="/chat/new" />
			<button
				type="submit"
				data-provider={id}
				className="flex h-10 w-full items-center justify-center rounded-md border border-border bg-background px-4 font-ui text-sm text-foreground transition-colors hover:bg-accent"
			>
				{/* PROVISIONAL copy (WS10 report). */}
				{`Continue with ${name}`}
			</button>
		</form>
	);
}
