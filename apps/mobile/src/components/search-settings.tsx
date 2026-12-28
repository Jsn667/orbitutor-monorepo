/**
 * The web search of the research assistant in Settings (issue 12 F1): the
 * "Search" keys of Providers, and "Search engine" of Agent. The names and the
 * rules are the desktop's (packages/ui keys-section.tsx, agent-section.tsx).
 */
import { SEARCH_ENGINES, type SearchEngineId, type UserSettings } from "@/lib/shared";

import { KeyRow, useKeys } from "./providers";
import { MenuButton, SettingRow } from "./setting-controls";
import { ErrorText, Section } from "./ui";

const NO_KEY = "Add a search key in Providers to search the web";

export function SearchKeys() {
	const { keys, error, read } = useKeys();
	return (
		<Section title="Search">
			{error ? <ErrorText testID="search-keys-error">{error}</ErrorText> : null}
			{keys
				? SEARCH_ENGINES.map(({ label, envVar }) => (
						<KeyRow
							key={envVar}
							name={envVar}
							label={label}
							masked={keys[envVar]}
							hint={`The research agent sends its search words to ${label}. The words can tell what you study. The terms and the prices of ${label} apply.`}
							onSaved={read}
						/>
					))
				: null}
		</Section>
	);
}

type Agent = UserSettings["agent"];

export function SearchEngineRow({
	agent,
	onChange,
}: {
	agent: Agent;
	onChange: (agent: NonNullable<Agent>) => void;
}) {
	const { keys, error } = useKeys();
	if (!keys) return null;
	const chosen = agent?.search?.engine;
	const live = SEARCH_ENGINES.filter((e) => keys[e.envVar]);
	const ready = chosen ? live.some((e) => e.id === chosen) : live.length > 0;
	function pick(value: SearchEngineId | "auto") {
		const { search: _old, ...rest } = agent ?? {};
		onChange(value === "auto" ? rest : { ...rest, search: { engine: value } });
	}
	return (
		<>
			<SettingRow label="Search engine" hint={ready ? undefined : NO_KEY}>
				<MenuButton
					value={chosen ?? "auto"}
					options={[
						{ value: "auto" as const, label: "Automatic" },
						...SEARCH_ENGINES.map(({ id, label }) => ({
							value: id,
							label,
							disabled: !live.some((e) => e.id === id),
						})),
					]}
					disabled={live.length === 0}
					onPick={pick}
					testID="search-engine"
				/>
			</SettingRow>
			{error ? <ErrorText testID="search-engine-error">{error}</ErrorText> : null}
		</>
	);
}
