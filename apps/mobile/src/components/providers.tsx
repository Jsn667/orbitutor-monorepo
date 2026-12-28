/**
 * The connections of Settings, "Providers" and of "Set up your models" (issue
 * 12 E): API keys and the ChatGPT plan. The names are those of the desktop
 * (fork components/settings/keys-section.tsx). A notice says where the data
 * goes before the learner connects anything.
 */
import { useCallback, useEffect, useState } from "react";

import type { Account, Browser } from "@/lib/chatgpt-auth";
import { chatGPTPhone } from "@/lib/chatgpt-native";
import { openLink } from "@/lib/open-link";
import { PROVIDER_HOSTS } from "@/lib/provider-hosts";
import { providerKeys } from "@/lib/provider-keys";
import { AUTH_PROVIDER_KEYS } from "@/lib/shared";
import { settingsChanged } from "@/lib/use-phone-settings";
import { describeError, userMessage, type UserMessage } from "@/lib/user-error";
import { AboveKeyboard } from "./keyboard-reveal";
import { PickSheet, SettingRow } from "./setting-controls";
import { SPACE } from "./spacing";
import { Body, Button, ErrorText, Field, StatusLine } from "./ui";

const notice = (name: string) =>
	`Your prompts, tool results, and relevant session context are sent to ${name} to run the work you select. Provider terms, data-use policies, and plan limits apply.`;
const BAD_KEY = userMessage(
	"This is not a complete key. Copy the full key, and then paste it again.",
);
const KEY_NOT_SAVED = userMessage("The phone could not save the key. Try again.");
const KEYS_NOT_READ = userMessage("The phone could not read your keys. Open this screen again.");
const OLD_BUILD = userMessage("This build cannot sign in to ChatGPT. Install a newer build.");
const NOT_CONFIRMED = userMessage(
	"You are signed out on this phone, but ChatGPT did not confirm it. To be sure, disconnect OrbiTutor in the ChatGPT settings.",
);

/** One row for each key name: some providers share a key. */
const PROVIDERS = AUTH_PROVIDER_KEYS.filter(
	(p, i, all) =>
		Object.hasOwn(PROVIDER_HOSTS, p.id) && all.findIndex((o) => o.envVar === p.envVar) === i,
);

/** The saved keys, masked. Null while the phone reads them. */
export function useKeys() {
	const [keys, setKeys] = useState<Record<string, string> | null>(null);
	const [error, setError] = useState<UserMessage | null>(null);
	const read = useCallback(() => {
		providerKeys.masked().then(setKeys, (e: unknown) => {
			console.warn("the keys were not read", e);
			setKeys({});
			setError(KEYS_NOT_READ);
		});
	}, []);
	useEffect(read, [read]);
	return { keys, error, read };
}

export function KeyRow({
	name,
	label,
	masked,
	empty = "Add key",
	hint,
	startOpen = false,
	onSaved,
}: {
	/** The desktop's name of the key, for example GEMINI_API_KEY. */
	name: string;
	label: string;
	masked: string | undefined;
	/** The value of a row with no key. */
	empty?: string;
	/** In place of the notice for a model provider. */
	hint?: string;
	startOpen?: boolean;
	onSaved: () => void;
}) {
	const [open, setOpen] = useState(startOpen);
	const [draft, setDraft] = useState("");
	const [error, setError] = useState<UserMessage | null>(null);
	const id = `key-${name}`;

	function change(action: Promise<void>) {
		setError(null);
		action.then(
			() => {
				setDraft("");
				setOpen(false);
				onSaved();
				settingsChanged();
			},
			(e: unknown) => {
				console.warn("the key was not saved", e);
				setError(KEY_NOT_SAVED);
			},
		);
	}
	function save() {
		const key = draft.trim();
		if (key.length < 12 || /\s/.test(key)) setError(BAD_KEY);
		else change(providerKeys.set(name, key));
	}

	return (
		<>
			<SettingRow
				label={label}
				value={masked ?? empty}
				onPress={() => {
					setOpen(!open);
					setDraft("");
					setError(null);
				}}
				testID={id}
			/>
			{open ? (
				<>
					<Body muted>{hint ?? notice(label)}</Body>
					<AboveKeyboard gap={SPACE.lg}>
						<Field
							label={`${label} key`}
							placeholder="Paste key…"
							value={draft}
							onChangeText={setDraft}
							secret
							testID={`${id}-field`}
						/>
						{error ? <ErrorText testID={`${id}-error`}>{error}</ErrorText> : null}
						<Button
							title="Save key"
							disabled={!draft.trim()}
							onPress={save}
							testID={`${id}-save`}
						/>
					</AboveKeyboard>
					{masked ? (
						<Button
							title="Remove key"
							kind="danger"
							onPress={() => change(providerKeys.remove(name))}
							testID={`${id}-remove`}
						/>
					) : null}
				</>
			) : null}
		</>
	);
}

/** "Model API keys": the saved keys, the suggestions, and "+ Add a provider". */
export function ModelKeys({ suggest = {} }: { suggest?: Record<string, string> }) {
	const { keys, error, read } = useKeys();
	const [adding, setAdding] = useState<string | null>(null);
	const [picking, setPicking] = useState(false);
	if (!keys) return null;
	const shown = PROVIDERS.filter((p) => keys[p.envVar] || suggest[p.envVar] || adding === p.envVar);
	const rest = PROVIDERS.filter((p) => !shown.includes(p));
	return (
		<>
			{error ? <ErrorText testID="keys-error">{error}</ErrorText> : null}
			{shown.map((p) => (
				<KeyRow
					key={p.envVar}
					name={p.envVar}
					label={suggest[p.envVar] ?? p.label}
					masked={keys[p.envVar]}
					startOpen={adding === p.envVar}
					onSaved={() => {
						setAdding(null);
						read();
					}}
				/>
			))}
			<SettingRow
				label="+ Add a provider"
				value={String(rest.length)}
				onPress={() => setPicking(true)}
				testID="add-provider"
			/>
			{picking ? (
				<PickSheet
					title="Add a provider"
					items={rest}
					keyOf={(p) => p.envVar}
					textOf={(p) => ({ name: p.label })}
					onPick={(p) => {
						setPicking(false);
						setAdding(p.envVar);
					}}
					onClose={() => setPicking(false)}
					placeholder="Search providers…"
					empty="No providers match."
					testID="providers-list"
				/>
			) : null}
		</>
	);
}

/** "Subscriptions": the ChatGPT plan. */
export function ChatGPTRow() {
	const phone = chatGPTPhone();
	const [account, setAccount] = useState<Account | null>(null);
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState<"signin" | "other" | null>(null);
	const [pasted, setPasted] = useState("");
	const [error, setError] = useState<UserMessage | null>(null);

	useEffect(() => {
		phone?.auth.account().then(setAccount, (e: unknown) => setError(describeError(e)));
	}, [phone]);

	const connected = Boolean(account?.tokens);
	const row = (
		<SettingRow
			label="ChatGPT"
			value={connected ? "Manage…" : "Connect"}
			onPress={() => {
				setOpen(!open);
				setError(phone ? null : OLD_BUILD);
			}}
			testID="chatgpt"
		/>
	);
	const problem = error ? <ErrorText testID="chatgpt-error">{error}</ErrorText> : null;
	if (!phone || !open)
		return (
			<>
				{row}
				{problem}
			</>
		);
	const { auth } = phone;

	async function run(kind: "signin" | "other", action: () => Promise<void>) {
		setError(null);
		setBusy(kind);
		try {
			await action();
			if (kind === "signin") setOpen(false);
		} catch (e) {
			setError(describeError(e));
		}
		setAccount(await auth.account().catch(() => null));
		setBusy(null);
		settingsChanged();
	}
	const signIn = (browser: Browser) =>
		void run("signin", async () => {
			setPasted("");
			await auth.signIn(browser);
		});
	const signOut = (forget: boolean) =>
		void run("other", async () => {
			if (!(await auth.signOut(forget))) setError(NOT_CONFIRMED);
		});
	function paste() {
		setError(null);
		try {
			auth.paste(pasted);
		} catch (e) {
			setError(describeError(e));
		}
	}

	return (
		<>
			{row}
			{connected ? (
				<>
					<Body testID="chatgpt-account">{`Signed in: ${account?.email ?? "ChatGPT account"}`}</Body>
					<Button
						title="Disconnect"
						kind="danger"
						disabled={busy !== null}
						testID="chatgpt-sign-out"
						onPress={() => signOut(false)}
					/>
				</>
			) : busy === "signin" ? (
				<>
					<StatusLine testID="chatgpt-waiting">Waiting for ChatGPT</StatusLine>
					<Body>If Safari cannot open the last page, copy its address and paste it here.</Body>
					<Field
						label="The address from Safari"
						placeholder="http://127.0.0.1…"
						value={pasted}
						onChangeText={setPasted}
						search
						testID="chatgpt-paste"
					/>
					<Button title="Use this address" kind="plain" disabled={!pasted.trim()} onPress={paste} />
					<Button title="Cancel" kind="plain" onPress={() => auth.cancel()} />
				</>
			) : (
				<>
					<Body muted>{notice("ChatGPT")}</Body>
					<Button
						title="Continue with ChatGPT"
						disabled={busy !== null}
						testID="chatgpt-sign-in"
						onPress={() => signIn("sheet")}
					/>
					<Button
						title="Use Safari instead"
						kind="plain"
						disabled={busy !== null}
						testID="chatgpt-safari"
						onPress={() => signIn("safari")}
					/>
					<Button
						title="OpenAI privacy"
						kind="plain"
						size="sm"
						onPress={() => openLink("https://openai.com/policies/privacy-policy/")}
					/>
					{account ? (
						<Button
							title="Forget the saved account"
							kind="plain"
							disabled={busy !== null}
							onPress={() => signOut(true)}
						/>
					) : null}
				</>
			)}
			{problem}
		</>
	);
}
