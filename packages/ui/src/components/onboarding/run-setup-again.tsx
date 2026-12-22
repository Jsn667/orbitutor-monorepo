"use client";
import { openOnboarding } from "./onboarding-signal.ts";

/** Settings' "Run setup again" (slice L7): closes Settings and opens the
 *  onboarding wizard at its first page. */
export function RunSetupAgain({ onClose }: { onClose: () => void }) {
	return (
		<button
			type="button"
			data-testid="settings-run-setup"
			onClick={() => { onClose(); openOnboarding(); }}
			className="mt-auto w-full shrink-0 rounded-sm px-3 py-1.5 text-left font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
		>
			Run setup again
		</button>
	);
}
