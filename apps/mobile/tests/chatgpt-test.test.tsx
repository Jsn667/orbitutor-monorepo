/** "Developer: ChatGPT sign-in" in Settings (issue 16). */
import { fireEvent, render, screen } from "@testing-library/react-native";

import { ChatGPTTestSection } from "@/components/chatgpt-test";
import { ChatGPTError, type Account } from "@/lib/chatgpt-auth";

const mockPhone = { current: null as unknown };
jest.mock("@/lib/chatgpt-native", () => ({ chatGPTPhone: () => mockPhone.current }));

function fakePhone() {
	let account: Account | null = null;
	const auth = {
		account: async () => account,
		signIn: jest.fn(async () => {
			account = {
				clientId: "c",
				subject: "s",
				email: "me@example.com",
				tokens: { accessToken: "a", refreshToken: "r", idToken: "i", scopes: [], expiresAt: 1 },
			};
		}),
		signOut: jest.fn(async () => {
			account = { ...account!, tokens: undefined };
			return false;
		}),
		accessToken: jest.fn(async () => "a"),
		cancel: jest.fn(),
		paste: jest.fn(),
	};
	return { auth, fetch: jest.fn() };
}

it("an old build says what to do", async () => {
	mockPhone.current = null;
	await render(<ChatGPTTestSection />);
	expect(screen.getByTestId("chatgpt-error")).toHaveTextContent(/Install a newer build/);
});

it("signs in, renews, and reports an unconfirmed sign-out", async () => {
	mockPhone.current = fakePhone();
	await render(<ChatGPTTestSection />);
	await fireEvent.press(await screen.findByTestId("chatgpt-sign-in"));
	expect(await screen.findByTestId("chatgpt-account")).toHaveTextContent(
		"Signed in: me@example.com",
	);
	await fireEvent.press(screen.getByTestId("chatgpt-renew"));
	expect(await screen.findByTestId("chatgpt-note")).toHaveTextContent("The sign-in is renewed.");
	await fireEvent.press(screen.getByTestId("chatgpt-sign-out"));
	expect(await screen.findByTestId("chatgpt-error")).toHaveTextContent(/did not confirm/);
	expect(screen.getByTestId("chatgpt-sign-in")).toBeTruthy();
});

it("shows the message of a failed sign-in", async () => {
	const phone = fakePhone();
	phone.auth.signIn.mockRejectedValue(new ChatGPTError("declined"));
	mockPhone.current = phone;
	await render(<ChatGPTTestSection />);
	await fireEvent.press(await screen.findByTestId("chatgpt-sign-in"));
	expect(await screen.findByTestId("chatgpt-error")).toHaveTextContent(/allow it/);
});
