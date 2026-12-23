/**
 * The state of a pull to refresh. The spinner shows only for a pull of the
 * learner: a read in the background (focus, server events) shows none,
 * because the spinner pushes the rows down under the finger.
 */
import { useState } from "react";

/** The props of a `RefreshControl`. `busy`: a read runs now. */
export function usePull(busy: boolean, refresh: () => void) {
	const [pulled, setPulled] = useState(false);
	// The read ended, or the pull started none (state that follows a prop).
	if (pulled && !busy) setPulled(false);
	return {
		refreshing: pulled && busy,
		onRefresh: () => {
			setPulled(true);
			refresh();
		},
	};
}
