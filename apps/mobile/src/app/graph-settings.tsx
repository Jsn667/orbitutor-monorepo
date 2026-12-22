/** Settings, "Graph" (issue 12 E). */
import { SwitchRow, TokensRow } from "@/components/setting-controls";
import { ErrorText, Screen } from "@/components/ui";
import { EXTRACTION_CHUNK_TOKENS_FLOOR, FACTORY_SETTINGS } from "@/lib/shared";
import { usePhoneSettings } from "@/lib/use-phone-settings";

export default function GraphSettingsScreen() {
	const { settings, save, error } = usePhoneSettings();
	const graph = { ...FACTORY_SETTINGS.graph, ...settings.graph };
	return (
		<Screen>
			<SwitchRow
				label="Extraction"
				hint="Off = the graph stops growing"
				value={graph.enabled}
				onChange={(enabled) => save({ graph: { ...settings.graph, enabled } })}
				testID="graph-extraction"
			/>
			<SwitchRow
				label="Graph rendering"
				hint="Off = the Graph tab shows the chains view"
				value={graph.rendering}
				onChange={(rendering) => save({ graph: { ...settings.graph, rendering } })}
				testID="graph-rendering"
			/>
			<TokensRow
				label="Extraction chunk budget"
				value={settings.graph?.extractionChunkTokens}
				standard={FACTORY_SETTINGS.graph.extractionChunkTokens}
				least={EXTRACTION_CHUNK_TOKENS_FLOOR}
				onChange={(extractionChunkTokens) =>
					save({ graph: { ...settings.graph, extractionChunkTokens } })
				}
				testID="graph-chunk"
			/>
			{error ? <ErrorText testID="settings-error">{error}</ErrorText> : null}
		</Screen>
	);
}
