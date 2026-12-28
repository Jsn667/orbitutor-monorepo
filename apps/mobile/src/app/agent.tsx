/** Settings, "Agent" (issue 12 E, F1). The switch of the pdf tool comes with that tool (F2). */
import { ModelSlots } from "@/components/model-slots";
import { SearchEngineRow } from "@/components/search-settings";
import { MenuButton, SettingRow, SwitchRow, TokensRow } from "@/components/setting-controls";
import { ErrorText, Screen, Section } from "@/components/ui";
import { COMPACTION_THRESHOLD_FLOOR, FACTORY_SETTINGS } from "@/lib/shared";
import { useModels, usePhoneSettings } from "@/lib/use-phone-settings";

const QUIZZING = [
	{ value: "choice", label: "Multiple choice" },
	{ value: "free", label: "Free recall" },
] as const;

/** The desktop's list (packages/ui agent-section.tsx), without pdf. */
const TOOLS = ["research", "demo", "visual"] as const;

export default function AgentScreen() {
	const { settings, save, error } = usePhoneSettings();
	const { models, error: modelsError } = useModels();
	const { agent, compaction } = settings;
	return (
		<Screen>
			<Section title="Models" first>
				<ModelSlots
					slots={settings.models ?? {}}
					models={models}
					thinking
					onChange={(next) => save({ models: next })}
				/>
				{modelsError ? <ErrorText testID="models-error">{modelsError}</ErrorText> : null}
			</Section>
			<Section title="Tools">
				<SwitchRow
					label="Graph tools"
					hint="Lets the tutor consult your knowledge map between sessions"
					value={agent?.graphTools?.enabled ?? true}
					onChange={(enabled) =>
						save({ agent: { ...agent, graphTools: { ...agent?.graphTools, enabled } } })
					}
					testID="graph-tools"
				/>
				<SettingRow label="Quizzing" hint="How both tutors check your understanding">
					<MenuButton
						value={agent?.tools?.explain ? "free" : "choice"}
						options={QUIZZING}
						onPick={(way) =>
							save({ agent: { ...agent, tools: { ...agent?.tools, explain: way === "free" } } })
						}
						testID="quizzing"
					/>
				</SettingRow>
				{TOOLS.map((tool) => (
					<SwitchRow
						key={tool}
						label={`Tool: ${tool}`}
						value={agent?.tools?.[tool] ?? true}
						onChange={(on) => save({ agent: { ...agent, tools: { ...agent?.tools, [tool]: on } } })}
						testID={`tool-${tool}`}
					/>
				))}
				<SearchEngineRow agent={agent} onChange={(next) => save({ agent: next })} />
			</Section>
			<Section title="Context">
				<TokensRow
					label="Compaction threshold"
					value={compaction?.thresholdTokens}
					standard={FACTORY_SETTINGS.compaction.thresholdTokens}
					least={COMPACTION_THRESHOLD_FLOOR}
					onChange={(thresholdTokens) => save({ compaction: { ...compaction, thresholdTokens } })}
					testID="compaction-threshold"
				/>
			</Section>
			{error ? <ErrorText testID="settings-error">{error}</ErrorText> : null}
		</Screen>
	);
}
