/** The Strong, Cheap and Vision rows of the desktop (issue 12 E). */
import type { ModelSlotName, UserSettings } from "@/lib/shared";
import { findModel, levelOf, type ModelOption } from "@/lib/use-phone-settings";
import { ModelButton, SettingRow, ThinkingButton } from "./setting-controls";

type Slots = NonNullable<UserSettings["models"]>;
export const SLOTS: readonly { id: ModelSlotName; label: string; hint: string }[] = [
	{ id: "strong", label: "Strong", hint: "The main model for your sessions" },
	{
		id: "cheap",
		label: "Cheap",
		hint: "The assistants that research, build demos, and grade your work",
	},
	{ id: "vision", label: "Vision", hint: "The assistants that draw and read PDFs" },
];

export function ModelSlots({
	slots,
	models,
	thinking,
	onChange,
}: {
	slots: Slots;
	models: ModelOption[] | null;
	/** Show the thinking menus, in place of the hints. */
	thinking?: boolean;
	onChange: (slots: Slots) => void;
}) {
	return SLOTS.map(({ id, label, hint }) => {
		const slot = slots[id];
		const set = (model: ModelOption, level: string | undefined) =>
			onChange({
				...slots,
				[id]: {
					...slot,
					model: { provider: model.provider, id: model.id },
					thinkingLevel: levelOf(model, level),
				},
			});
		const model = findModel(models, slot?.model);
		return (
			<SettingRow key={id} label={label} hint={thinking ? undefined : hint}>
				<ModelButton
					value={slot?.model}
					models={models}
					vision={id === "vision"}
					onPick={(picked) => set(picked, slot?.thinkingLevel)}
					testID={`slot-${id}`}
				/>
				{thinking ? (
					<ThinkingButton
						model={model}
						value={slot?.thinkingLevel}
						onPick={(level) => set(model!, level)}
						testID={`slot-${id}-thinking`}
					/>
				) : null}
			</SettingRow>
		);
	});
}
