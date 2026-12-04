/**
 * "Developer: ChatGPT sign-in" in Settings (issue 16): signs in with ChatGPT
 * on this phone, asks for one short reply, and gets new tokens. It is a test
 * for the solo version (issue 12), not a feature for learners.
 */
import { useEffect, useState } from "react";

import { chatGPTPhone } from "@/lib/chatgpt-native";
import type { Account, Browser } from "@/lib/chatgpt-auth";
import { askOnce, type Reply } from "@/lib/chatgpt-reply";
import { describeError, userMessage, type UserMessage } from "@/lib/user-error";
import { Body, Button, ErrorText, Field, Section, StatusLine } from "./ui";

const OLD_BUILD = userMessage("This build cannot sign in to ChatGPT. Install a newer build.");
const NOT_CONFIRMED = userMessage(
	"You are signed out on this phone, but ChatGPT did not confirm it. To be sure, disconnect OrbiTutor in the ChatGPT settings.",
);
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export function ChatGPTTestSection() {
	const phone = chatGPTPhone();
	const [account, setAccount] = useState<Account | null>(null);
	const [busy, setBusy] = useState<"signin" | "reply" | "other" | null>(null);
	const [pasted, setPasted] = useState("");
	const [note, setNote] = useState("");
	const [reply, setReply] = useState<Reply | null>(null);
	const [error, setError] = useState<UserMessage | null>(null);

	useEffect(() => {
		phone?.auth.account().then(setAccount, (e: unknown) => setError(describeError(e)));
	}, [phone]);

	const title = "Developer: ChatGPT sign-in";
	if (!phone)
		return (
			<Section title={title}>
				<ErrorText testID="chatgpt-error">{OLD_BUILD}</ErrorText>
			</Section>
		);
	const { auth, fetch } = phone;

	async function run(kind: "signin" | "reply" | "other", action: () => Promise<void>) {
		setError(null);
		setNote("");
		setReply(null);
		setBusy(kind);
		try {
			await action();
		} catch (e) {
			setError(describeError(e));
		}
		setAccount(await auth.account().catch(() => null));
		setBusy(null);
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
		<Section
			title={title}
			hint="A test for lessons without a computer. It uses your ChatGPT plan for one short reply."
		>
			{account?.tokens ? (
				<>
					<Body testID="chatgpt-account">{`Signed in: ${account.email ?? "ChatGPT account"}`}</Body>
					<Button
						title="Ask for a short reply"
						busy={busy === "reply"}
						disabled={busy !== null}
						testID="chatgpt-ask"
						onPress={() =>
							void run("reply", async () => {
								const token = await auth.accessToken();
								setReply(await askOnce(fetch, token, "Why is the sky blue?", setNote));
							})
						}
					/>
					<Button
						title="Renew the sign-in"
						kind="plain"
						disabled={busy !== null}
						testID="chatgpt-renew"
						onPress={() =>
							void run("other", async () => {
								await auth.accessToken(true);
								setNote("The sign-in is renewed.");
							})
						}
					/>
					<Button
						title="Sign out"
						kind="plain"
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
			{note ? <Body testID="chatgpt-note">{note}</Body> : null}
			{reply ? (
				<Body testID="chatgpt-times">
					{`${reply.model}: first words after ${seconds(reply.firstMs)}, complete after ${seconds(reply.totalMs)}.`}
				</Body>
			) : null}
			{error ? <ErrorText testID="chatgpt-error">{error}</ErrorText> : null}
		</Section>
	);
}
