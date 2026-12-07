import type { Metadata } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@orbitutor/ui/components/sidebar.tsx";
import { ActivityProvider } from "@orbitutor/ui/components/activity-dock.tsx";
import { ServerEventsProvider } from "@orbitutor/ui/components/server-events.tsx";
import { AppearanceProvider } from "@orbitutor/ui/components/settings/appearance.tsx";
import { PluginsProvider } from "@orbitutor/ui/components/plugins.tsx";
import { CapabilitiesProvider } from "@orbitutor/ui/components/capabilities.tsx";
import { UploadsProbe } from "@orbitutor/ui/components/uploads-probe.tsx";
import { HostedProvider } from "../components/hosted-context.tsx";
import { HostedAppFacts } from "../components/hosted-app-facts.tsx";
import { defaultThemeBoot, readThemeBoot } from "@orbitutor/server/server/index.ts";
import { capabilityStates, hostedSessionUser, optionalPageUser, withPageUser } from "../server/index.ts";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in the shared styles — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

export const metadata: Metadata = {
	title: "OrbiTutor",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
};

/** What the layout reads on the server: the signed-in user's theme and
 * display fields, read as that user; without a session (only /sign-in
 * renders then: proxy.ts sends every other page there) the factory theme,
 * reading no store. */
async function boot() {
	const ctx = await optionalPageUser();
	if (!ctx) return { signedIn: false, themeBoot: defaultThemeBoot(), user: undefined };
	const { themeBoot, user } = await withPageUser(async () => ({ themeBoot: readThemeBoot(), user: await hostedSessionUser() }));
	return { signedIn: true, themeBoot, user };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the theme
	// is the signed-in user's, read per request.
	await connection();
	const { signedIn, themeBoot, user } = await boot();
	const { appearance, theme, vars } = themeBoot;
	return (
		<html
			lang="en"
			className={`${theme.mode} ${ui.variable} ${prose.variable}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body className="min-h-dvh antialiased">
			{/* Capability gating (WS7): what the web app offers, read once. */}
			<CapabilitiesProvider capabilities={capabilityStates()}>
			<HostedProvider user={user}>
			{/* The web app's facts and slots for the shared UI (drawer sidebar,
				 bare sign-in page, onboarding, account menu). */}
			<HostedAppFacts>
			{signedIn ? (
			// The notification channel rides OUTSIDE everything: sidebar, dock,
			// and pages all subscribe as the polls retire (push S3, 2026-10-02).
			<ServerEventsProvider>
				{/* Turns on browser uploads (attach button, drop zone, notes import). */}
				<UploadsProbe />
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			) : (
				// /sign-in: no user, so no event stream, plugins or activity
				// (they read signed-in data); a bare page.
				<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
					<main className="min-w-0 flex-1">{children}</main>
				</AppearanceProvider>
			)}
			</HostedAppFacts>
			</HostedProvider>
			</CapabilitiesProvider>
		</body>
		</html>
	);
}
