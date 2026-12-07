import { cookies } from "next/headers";
import { AppProviders } from "@orbitutor/ui/providers";
import { USER_COOKIE } from "../server/user.ts";
import "./globals.css";

export const metadata = { title: "OrbiTutor" };

/** Web-owned root layout: the shared providers from @orbitutor/ui, with the
 * facts only this app knows (it is the web app; who is signed in). */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
	const user = (await cookies()).get(USER_COOKIE)?.value;
	return (
		<html lang="en" suppressHydrationWarning>
			<body className="min-h-dvh antialiased">
				<AppProviders facts={{ app: "web", user: user ? { name: user } : undefined }}>{children}</AppProviders>
			</body>
		</html>
	);
}
