/**
 * Pair with the Mac: scan the QR code from "Phone Access…" in the desktop
 * app, or paste the pairing text ("Copy pairing text" on the Mac). The paste
 * field is for the iOS Simulator and for a phone without a working camera.
 *
 * With a protocol 3 Mac, the Mac asks "Allow <phone>?" after the code. While
 * the phone polls for that answer, the screen shows "Confirm on the Mac:
 * click Allow." and a Cancel button in place of the scan and paste sections.
 */
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import * as Device from "expo-device";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import {
	Body,
	Button,
	ErrorBanner,
	FONT,
	Screen,
	Section,
	Spinner,
	TYPE,
	usePalette,
} from "@/components/ui";
import { useConnection } from "@/lib/connection-context";
import { PairingCancelledError } from "@/lib/pairing";
import { describeError, userMessage, type UserMessage } from "@/lib/user-error";
import { SPACE } from "@/components/spacing";

export default function PairScreen() {
	const { state, monitor } = useConnection();
	const c = usePalette();
	const [permission, requestPermission] = useCameraPermissions();
	const [scanning, setScanning] = useState(false);
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<UserMessage | null>(null);
	/** True while the Mac asks the user to allow this phone. */
	const [waiting, setWaiting] = useState(false);
	const handled = useRef(false); // the camera reports the same code many times
	const pairing = useRef<AbortController | null>(null);

	// Stop the polls when the screen closes.
	useEffect(() => () => pairing.current?.abort(), []);

	const removedMessage = state.status === "unpaired" ? state.message : undefined;

	async function submit(pairingText: string) {
		const controller = new AbortController();
		pairing.current = controller;
		setBusy(true);
		setError(null);
		try {
			await monitor.pairWith(pairingText, Device.deviceName ?? "iPhone", {
				signal: controller.signal,
				onWaitingForAllow: () => setWaiting(true),
			});
			// The root layout now shows the home screen. From Settings, "Where
			// lessons run" moves the lessons to the computer.
			if (state.status === "onPhone") router.back();
		} catch (err) {
			// Cancel is not an error: the screen is ready for a new code.
			if (!(err instanceof PairingCancelledError)) setError(describeError(err));
			handled.current = false;
		} finally {
			if (pairing.current === controller) pairing.current = null;
			setWaiting(false);
			setBusy(false);
		}
	}

	function cancel() {
		pairing.current?.abort();
	}

	if (waiting)
		return (
			<Screen>
				<Section title="Allow this phone" first>
					<View style={styles.waiting} accessibilityLiveRegion="polite">
						<Spinner />
						<Body testID="pair-waiting">Confirm on the computer: click Allow.</Body>
					</View>
					<Button title="Cancel" kind="plain" onPress={cancel} testID="pair-cancel" />
				</Section>
			</Screen>
		);

	function onScanned(result: BarcodeScanningResult) {
		if (handled.current) return;
		handled.current = true;
		setScanning(false);
		void submit(result.data);
	}

	async function startScan() {
		setError(null);
		const answer = permission?.granted ? permission : await requestPermission();
		if (answer.granted) {
			handled.current = false;
			setScanning(true);
		} else
			setError(
				userMessage(
					"OrbiTutor cannot use the camera. Allow the camera in Settings, or paste the pairing text below.",
				),
			);
	}

	return (
		<Screen>
			{removedMessage ? <ErrorBanner testID="removed-message" text={removedMessage} /> : null}
			<Section title="Scan the QR code" first>
				<Body muted>
					{
						'On your computer, open OrbiTutor. On a Mac, select "Phone Access…" in the OrbiTutor menu. On Windows, select it in Settings, General. Turn it on, and click "Show QR code".'
					}
				</Body>
				{scanning ? (
					<View style={styles.camera}>
						<CameraView
							style={StyleSheet.absoluteFill}
							facing="back"
							barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
							onBarcodeScanned={onScanned}
						/>
					</View>
				) : null}
				{scanning ? (
					<Button
						title="Stop scan"
						kind="plain"
						onPress={() => setScanning(false)}
						testID="stop-scan"
					/>
				) : (
					<Button
						title="Scan QR code"
						onPress={() => void startScan()}
						disabled={busy}
						testID="scan"
					/>
				)}
			</Section>
			<Section title="Or paste the pairing text">
				<Body muted>{'On the computer, click "Copy pairing text". Then paste it here.'}</Body>
				<TextInput
					testID="pairing-text"
					accessibilityLabel="Pairing text"
					value={text}
					onChangeText={setText}
					placeholder='{"lh":3,...}'
					placeholderTextColor={c.muted}
					autoCapitalize="none"
					autoCorrect={false}
					multiline
					style={[styles.input, { color: c.text, borderColor: c.line, backgroundColor: c.bg }]}
				/>
				<Button
					title="Pair"
					onPress={() => void submit(text)}
					disabled={!text.trim()}
					busy={busy}
					testID="pair"
				/>
			</Section>
			{error ? <ErrorBanner testID="pair-error" text={error} /> : null}
		</Screen>
	);
}

const styles = StyleSheet.create({
	waiting: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	camera: { aspectRatio: 1, borderRadius: 16, overflow: "hidden", backgroundColor: "#000" },
	/** The pairing text is JSON: the mono font. */
	input: {
		minHeight: 90,
		borderWidth: 1,
		borderRadius: 12,
		padding: SPACE.md,
		...TYPE.sm,
		fontFamily: FONT.ui,
		textAlignVertical: "top",
	},
});
