import type { Metadata } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@orbitutor/ui/components/sidebar.tsx";
import { ActivityProvider } from "@orbitutor/ui/components/activity-dock.tsx";
import { ServerEventsProvider } from "@orbitutor/ui/components/server-events.tsx";
import { AppearanceProvider } from "@orbitutor/ui/components/settings/appearance.tsx";
import UpdateBanner from "@/components/update-banner.tsx";
import { DesktopSlots } from "@/components/desktop-slots.tsx";
import { PluginsProvider } from "@orbitutor/ui/components/plugins.tsx";
import { CapabilitiesProvider } from "@orbitutor/ui/components/capabilities.tsx";
import { HostedProvider } from "../components/hosted/hosted-context.tsx";
import { HostedAppFacts } from "../components/hosted/hosted-app-facts.tsx";
import { defaultThemeBoot, readThemeBoot } from "@orbitutor/server/server/index.ts";
import { capabilityStates, hostedSessionUser, isHosted, optionalPageUser, withPageUser } from "../src/server/hosted/index.ts";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

export const metadata: Metadata = {
	title: "OrbiTutor",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
};

/** What the layout reads on the server. Desktop: the record's theme.
 * Hosted: the signed-in user's theme and display fields, read as that user;
 * without a session (only /sign-in renders then: proxy.ts sends every other
 * page there) the factory theme, reading no store. */
async function boot() {
	if (!isHosted()) return { hosted: false, signedIn: true, themeBoot: readThemeBoot(), user: undefined };
	const ctx = await optionalPageUser();
	if (!ctx) return { hosted: true, signedIn: false, themeBoot: defaultThemeBoot(), user: undefined };
	const { themeBoot, user } = await withPageUser(async () => ({ themeBoot: readThemeBoot(), user: await hostedSessionUser() }));
	return { hosted: true, signedIn: true, themeBoot, user };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the
	// record and the theme files are per-machine disk state — without it a
	// prerendered route (settings) would bake the BUILD machine's record.
	await connection();
	const { hosted, signedIn, themeBoot, user } = await boot();
	const { appearance, theme, vars } = themeBoot;
	return (
		<html
			lang="en"
			className={`${theme.mode} ${ui.variable} ${prose.variable}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			{/* Hosted capability gating (WS7): what this mode offers, read once. */}
			<CapabilitiesProvider capabilities={capabilityStates()}>
			<HostedProvider hosted={hosted} user={user}>
			<HostedAppFacts hosted={hosted}>
			{/* The desktop's own UI in the shared screens' slots (added to the hosted ones). */}
			<DesktopSlots>
			{signedIn ? (
			<ServerEventsProvider>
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
				// Hosted /sign-in: no user, so no event stream, plugins or
				// activity (they read signed-in data); a bare page.
				<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
					<main className="min-w-0 flex-1">{children}</main>
				</AppearanceProvider>
			)}
			</DesktopSlots>
			</HostedAppFacts>
			</HostedProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
			</CapabilitiesProvider>
		</body>
		</html>
	);
}
