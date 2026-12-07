import { notFound } from "next/navigation";
import { isHosted, signInButtons } from "@/src/server";
import { SignInButton } from "./sign-in-button";

export const dynamic = "force-dynamic";

/** Hosted sign-in (WS1): one server-rendered button per enabled provider
 * (AUTH_PROVIDERS). Plain functional markup; WS10 owns the visuals. The
 * desktop has no sign-in page. */
export default function SignInPage() {
	if (!isHosted()) notFound();
	const providers = signInButtons();
	return (
		<main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-3 p-6">
			<h1 className="text-xl">Sign in</h1>
			{providers.map((p) => <SignInButton key={p.id} id={p.id} name={p.name} />)}
		</main>
	);
}
