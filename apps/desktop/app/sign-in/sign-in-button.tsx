"use client";

import { useState } from "react";

/** Starts the OAuth flow: Better Auth answers with the provider's authorize
 * URL (state + PKCE stored server-side) and the browser goes there. The
 * callback lands on /chat/new; a failed callback comes back to /sign-in. */
export function SignInButton({ id, name }: { id: string; name: string }) {
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	async function start() {
		setPending(true);
		setFailed(false);
		try {
			const res = await fetch("/api/auth/sign-in/social", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ provider: id, callbackURL: "/chat/new", errorCallbackURL: "/sign-in", disableRedirect: true }),
			});
			const body = (await res.json().catch(() => null)) as { url?: unknown } | null;
			if (!res.ok || typeof body?.url !== "string") throw new Error(`sign-in start answered ${res.status}`);
			window.location.assign(body.url);
		} catch {
			setFailed(true);
			setPending(false);
		}
	}
	return (
		<>
			<button
				type="button"
				data-provider={id}
				disabled={pending}
				onClick={start}
				className="flex h-10 w-full items-center justify-center rounded-md border border-border bg-background px-4 font-ui text-sm text-foreground transition-colors hover:bg-accent disabled:opacity-60"
			>
				{/* PROVISIONAL copy (WS10 report). */}
				{`Continue with ${name}`}
			</button>
			{failed ? <p role="alert" className="text-center text-xs text-error">Sign-in failed. Try again.</p> : null}
		</>
	);
}
