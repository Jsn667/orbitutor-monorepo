/**
 * Pair with the computer: the pairing panel (src/components/pairing-panel.tsx)
 * on its own screen. The onboarding wizard shows the same panel.
 */
import { router } from "expo-router";

import { PairingPanel } from "@/components/pairing-panel";
import { Screen } from "@/components/ui";
import { useConnection } from "@/lib/connection-context";

export default function PairScreen() {
	const { state } = useConnection();
	return (
		<Screen>
			<PairingPanel
				onPaired={() => {
					// The root layout now shows the home screen. From Settings, "Where
					// lessons run" moves the lessons to the computer.
					if (state.status === "onPhone") router.back();
				}}
			/>
		</Screen>
	);
}
