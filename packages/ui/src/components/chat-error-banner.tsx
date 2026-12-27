"use client";

import { Button } from "#ui/components/ui/button.tsx";
import { chatErrorText, isSignInRefusal } from "#ui/lib/chat-error-text.ts";
import { useAppFacts } from "#ui/providers.tsx";

/** The chat's error banner, with the actions that can help. */
export function ChatErrorBanner({ message, onRetry }: {
	message: string;
	/** Set when the last turn failed and can run again. */
	onRetry?: () => void;
}) {
	const { signInPath } = useAppFacts();
	return (
		<div data-testid="chat-error-banner" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
			<span role="alert" data-testid="chat-error-text">{chatErrorText(message)}</span>
			<span className="flex shrink-0 items-center gap-2">
				{signInPath && isSignInRefusal(message) && (
					// A new tab: this page keeps the typed text.
					<Button asChild variant="outline" size="xs">
						<a href={signInPath} target="_blank" rel="noopener" data-testid="chat-sign-in">Sign in (new tab)</a>
					</Button>
				)}
				{onRetry && (
					<Button variant="outline" size="xs" data-testid="retry-failed-turn" onClick={onRetry}>
						Retry
					</Button>
				)}
			</span>
		</div>
	);
}
