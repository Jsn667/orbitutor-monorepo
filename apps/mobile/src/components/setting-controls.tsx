/**
 * The rows and the menus of the phone settings (issue 12 E): the desktop's
 * SettingsRow, and its menus as iOS menus. A long list opens as a sheet with a
 * search field.
 */
import { Button as MenuItem, Host, Menu } from "@expo/ui/swift-ui";
import { disabled as isDisabled, font, foregroundStyle } from "@expo/ui/swift-ui/modifiers";
import type { SymbolViewProps } from "expo-symbols";
import { useState, type ReactNode } from "react";
import { FlatList, Modal, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { AUTH_PROVIDER_KEYS } from "@/lib/shared";
import { levelOf, type ModelOption } from "@/lib/use-phone-settings";
import { SPACE } from "./spacing";
import { Body, Field, FONT, Icon, Title, TYPE, usePalette } from "./ui";

export function SettingRow({
	label,
	hint,
	icon,
	value,
	children,
	onPress,
	testID,
}: {
	label: string;
	hint?: string;
	icon?: SymbolViewProps["name"];
	/** A quiet value before the arrow of a row that opens something. */
	value?: string;
	/** The control at the right. */
	children?: ReactNode;
	onPress?: () => void;
	testID?: string;
}) {
	const c = usePalette();
	const content = (
		<>
			{icon ? <Icon name={icon} size={16} color={c.muted} /> : null}
			<View style={styles.text}>
				<Body>{label}</Body>
				{hint ? <Text style={[styles.hint, { color: c.muted }]}>{hint}</Text> : null}
			</View>
			{value ? <Text style={[styles.hint, { color: c.muted }]}>{value}</Text> : null}
			{children}
			{onPress ? <Icon name="chevron.right" size={12} color={c.muted} /> : null}
		</>
	);
	if (!onPress) return <View style={styles.row}>{content}</View>;
	return (
		<Pressable style={styles.row} onPress={onPress} accessibilityRole="button" testID={testID}>
			{content}
		</Pressable>
	);
}

export function SwitchRow({
	label,
	hint,
	value,
	onChange,
	testID,
}: {
	label: string;
	hint?: string;
	value: boolean;
	onChange: (value: boolean) => void;
	testID: string;
}) {
	const c = usePalette();
	return (
		<SettingRow label={label} hint={hint}>
			<Switch
				testID={testID}
				accessibilityLabel={label}
				value={value}
				trackColor={{ true: c.accent }}
				style={styles.switch}
				onValueChange={onChange}
			/>
		</SettingRow>
	);
}

/** A number of tokens. It is saved when the learner leaves the field. Empty: the default. */
export function TokensRow({
	label,
	hint,
	value,
	standard,
	least,
	onChange,
	testID,
}: {
	label: string;
	hint?: string;
	value: number | undefined;
	standard: number;
	least: number;
	onChange: (value: number | undefined) => void;
	testID: string;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	function save() {
		if (draft === null) return;
		const number = Math.round(Number(draft));
		if (!draft.trim()) onChange(undefined);
		// A wrong text is not saved, and the field shows the saved number again.
		else if (number > 0 && Number.isSafeInteger(number)) onChange(Math.max(least, number));
		setDraft(null);
	}
	return (
		<SettingRow label={label} hint={hint}>
			<View style={styles.number}>
				<Field
					label={label}
					value={draft ?? String(value ?? standard)}
					onChangeText={setDraft}
					onBlur={save}
					number
					testID={testID}
				/>
			</View>
			<Body muted>tok</Body>
		</SettingRow>
	);
}

/** A short list as an iOS menu. */
export function MenuButton<T extends string>({
	value,
	options,
	disabled = false,
	onPick,
	testID,
}: {
	value: string | undefined;
	options: readonly { value: T; label: string; disabled?: boolean }[];
	disabled?: boolean;
	onPick: (value: T) => void;
	testID: string;
}) {
	const c = usePalette();
	return (
		<Host matchContents>
			<Menu
				label={`${options.find((o) => o.value === value)?.label ?? "—"} ▾`}
				testID={testID}
				modifiers={[
					foregroundStyle(disabled ? c.muted : c.text),
					font({ family: FONT.ui, size: 12.5 }),
					isDisabled(disabled),
				]}
			>
				{options.map((option) => (
					<MenuItem
						key={option.value}
						label={option.label}
						systemImage={option.value === value ? "checkmark" : undefined}
						onPress={() => onPick(option.value)}
						modifiers={[isDisabled(option.disabled ?? false)]}
						testID={`${testID}-${option.value}`}
					/>
				))}
			</Menu>
		</Host>
	);
}

/** A long list in a sheet, with a search field. */
export function PickSheet<T>({
	title,
	items,
	keyOf,
	textOf,
	onPick,
	onClose,
	placeholder,
	empty,
	testID,
}: {
	title: string;
	items: readonly T[];
	keyOf: (item: T) => string;
	/** The name, and a quiet line under it. The search reads both. */
	textOf: (item: T) => { name: string; detail?: string };
	onPick: (item: T) => void;
	onClose: () => void;
	placeholder: string;
	empty: string;
	testID: string;
}) {
	const c = usePalette();
	const [query, setQuery] = useState("");
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const found = items.filter((item) => {
		const { name, detail = "" } = textOf(item);
		const text = `${name} ${detail}`.toLowerCase();
		return words.every((word) => text.includes(word));
	});
	return (
		<Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
			<SafeAreaProvider>
				<SafeAreaView
					edges={["bottom"]}
					style={[styles.sheet, { backgroundColor: c.bg }]}
					testID={testID}
				>
					<View style={styles.row}>
						<View style={styles.text}>
							<Title>{title}</Title>
						</View>
						<Pressable
							onPress={onClose}
							hitSlop={SPACE.md}
							accessibilityRole="button"
							accessibilityLabel="Close"
							testID={`${testID}-close`}
						>
							<Icon name="xmark" size={16} color={c.muted} />
						</Pressable>
					</View>
					<Field
						label={placeholder}
						placeholder={placeholder}
						value={query}
						onChangeText={setQuery}
						search
						testID={`${testID}-search`}
					/>
					<FlatList
						data={found}
						keyExtractor={keyOf}
						keyboardShouldPersistTaps="handled"
						automaticallyAdjustKeyboardInsets
						ListEmptyComponent={<Body muted>{empty}</Body>}
						renderItem={({ item }) => {
							const { name, detail } = textOf(item);
							return (
								<SettingRow
									label={name}
									hint={detail}
									onPress={() => onPick(item)}
									testID={`${testID}-${keyOf(item)}`}
								/>
							);
						}}
					/>
				</SafeAreaView>
			</SafeAreaProvider>
		</Modal>
	);
}

const providerName = (id: string) =>
	id === "chatgpt" ? "ChatGPT" : (AUTH_PROVIDER_KEYS.find((p) => p.id === id)?.label ?? id);

/** The model menu of the desktop: the name of the model, and a list with a search. */
export function ModelButton({
	value,
	models,
	vision,
	onPick,
	testID,
}: {
	value: { provider: string; id: string } | undefined;
	/** Null while the phone reads them. */
	models: ModelOption[] | null;
	/** Only models that can read pictures. */
	vision?: boolean;
	onPick: (model: ModelOption) => void;
	testID: string;
}) {
	const c = usePalette();
	const [open, setOpen] = useState(false);
	const name = models?.find((m) => m.id === value?.id && m.provider === value.provider)?.name;
	return (
		<>
			<Pressable
				onPress={() => setOpen(true)}
				disabled={models === null}
				hitSlop={SPACE.sm}
				accessibilityRole="button"
				testID={testID}
				style={styles.model}
			>
				<Text style={[styles.value, { color: c.text }]} numberOfLines={1}>
					{`${name ?? value?.id ?? "—"} ▾`}
				</Text>
			</Pressable>
			{open ? (
				<PickSheet
					title="Model"
					items={(models ?? []).filter((m) => !vision || m.vision)}
					keyOf={(m) => `${m.provider}/${m.id}`}
					textOf={(m) => ({ name: m.name, detail: `${providerName(m.provider)} · ${m.id}` })}
					onPick={(model) => {
						setOpen(false);
						onPick(model);
					}}
					onClose={() => setOpen(false)}
					placeholder="Search models…"
					empty="No models match."
					testID={`${testID}-list`}
				/>
			) : null}
		</>
	);
}

export function ThinkingButton({
	model,
	value,
	onPick,
	testID,
}: {
	model: ModelOption | undefined;
	value: string | undefined;
	onPick: (level: string) => void;
	testID: string;
}) {
	if (!model) return null;
	return (
		<MenuButton
			value={levelOf(model, value) ?? "off"}
			options={model.levels.map((level) => ({ value: level, label: level }))}
			onPick={onPick}
			testID={testID}
		/>
	);
}

const styles = StyleSheet.create({
	row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 48 },
	text: { flex: 1, gap: SPACE.xs },
	hint: { ...TYPE.xs, fontFamily: FONT.ui },
	/** React Native puts a Switch at the top of its row. */
	switch: { alignSelf: "center" },
	number: { width: 96 },
	sheet: { flex: 1, padding: SPACE.lg, gap: SPACE.md },
	model: { maxWidth: 170, minHeight: 32, justifyContent: "center" },
	value: { ...TYPE.sm, fontFamily: FONT.ui },
});
