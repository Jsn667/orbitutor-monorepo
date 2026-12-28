/** Settings, "Providers" (issue 12 E): the keys and the sign-ins of this phone. */
import { DictationSection } from "@/components/dictation-settings";
import { ChatGPTRow, ModelKeys } from "@/components/providers";
import { SearchKeys } from "@/components/search-settings";
import { Screen, Section } from "@/components/ui";

export default function ProvidersScreen() {
	return (
		<Screen>
			<Section title="Model API keys" first>
				<ModelKeys />
			</Section>
			<Section title="Subscriptions">
				<ChatGPTRow />
			</Section>
			<DictationSection />
			<SearchKeys />
		</Screen>
	);
}
