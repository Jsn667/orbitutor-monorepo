/**
 * Shows the hidden page of the assistants (src/lib/hidden-pages.ts, D-031).
 * WebKit runs a page only when it is on the screen, so the page is there, but
 * the learner cannot see it, touch it or hear it. It is a WebIsland, so it
 * has the same locks as each other page of a lesson.
 */
import { useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import { hiddenPages, type HiddenPages } from "@/lib/hidden-pages";

import { WebIsland } from "./web-island";

const NO_DATA = {};

export function HiddenPageHost({ pages = hiddenPages }: { pages?: HiddenPages }) {
	const page = useSyncExternalStore(pages.subscribe, pages.current);
	if (!page) return null;
	return (
		<View
			style={styles.page}
			pointerEvents="none"
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
			testID="hidden-page"
		>
			<WebIsland
				key={page.id}
				html={page.html}
				script={page.script}
				data={NO_DATA}
				minHeight={0}
				maxHeight={0}
				fill
				demo={page.demo}
				onOtherMessage={(raw) => pages.received(page.id, raw)}
				onFail={() => pages.stopped(page.id)}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	/** The width of a phone, as the learner will see the demo. */
	page: { position: "absolute", top: 0, left: 0, width: 390, height: 700, opacity: 0, zIndex: -1 },
});
