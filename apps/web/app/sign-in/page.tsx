import { testSignInAllowed } from "../../server/auth-mode.ts";

export const dynamic = "force-dynamic";

export default function SignInPage() {
	return (
		<main className="p-8" data-testid="sign-in">
			<h1 className="text-xl font-semibold">Sign in</h1>
			<p data-test-sign-in={testSignInAllowed() ? "on" : "off"}>Spike sign-in page.</p>
		</main>
	);
}
