/**
 * "Set up your models" (issue 12 E), after "Use without a computer": first a
 * connection, then the models. The desktop's setup has the same two steps.
 * The learner can go back at any time: Settings has the same choices.
 */
import { router } from "expo-router";
import { useState } from "react";

import { ModelSlots, SLOTS } from "@/components/model-slots";
import { ChatGPTRow, ModelKeys } from "@/components/providers";
import { Body, Button, ErrorText, Loading, Screen, Section } from "@/components/ui";
import type { UserSettings } from "@/lib/shared";
import { levelOf, useModels, usePhoneSettings } from "@/lib/use-phone-settings";

/** The providers that most learners know, with the names of their models. */
const SUGGEST = { GEMINI_API_KEY: "Google (Gemini)", ANTHROPIC_API_KEY: "Anthropic (Claude)" };

export default function SetupModelsScreen() {
	const { models, error, refresh } = useModels();
	const { settings, save, error: notSaved } = usePhoneSettings();
	const [picked, setPicked] = useState<NonNullable<UserSettings["models"]>>({});
	if (!models) return <Loading />;
	const problem = error ? (
		<>
			<ErrorText testID="models-error">{error}</ErrorText>
			<Button title="Try again" kind="plain" size="sm" onPress={refresh} testID="models-retry" />
		</>
	) : null;

	if (models.length === 0)
		return (
			<Screen>
				{problem}
				<Section title="Subscriptions" first>
					<ChatGPTRow />
				</Section>
				<Section title="Model API keys">
					<ModelKeys suggest={SUGGEST} />
				</Section>
				<Body muted>You need one connection to start.</Body>
			</Screen>
		);

	// The ChatGPT plan lists its best model first. A key has no such order.
	const first = models[0]!.provider === "chatgpt" ? models : [];
	const slots = { ...picked };
	for (const { id } of SLOTS) {
		const model = first.find((m) => id !== "vision" || m.vision);
		slots[id] ??=
			settings.models?.[id] ??
			(model && {
				model: { provider: model.provider, id: model.id },
				thinkingLevel: levelOf(model),
			});
	}
	return (
		<Screen>
			{problem}
			<ModelSlots slots={slots} models={models} onChange={setPicked} />
			{notSaved ? <ErrorText testID="setup-error">{notSaved}</ErrorText> : null}
			<Button
				title="Save"
				disabled={SLOTS.some(({ id }) => !slots[id]?.model)}
				onPress={() => {
					if (save({ models: { ...settings.models, ...slots } })) router.back();
				}}
				testID="setup-save"
			/>
		</Screen>
	);
}
