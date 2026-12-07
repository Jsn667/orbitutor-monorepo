"use client";
import { ThemeProvider } from "next-themes";
import { createContext, useContext, type ReactNode } from "react";

/** What the app tells the UI about itself (spike WS20): the pattern that
 * replaces `isHosted()` in components — the app passes facts as props at
 * the layout, the UI never reads a mode. */
export interface AppFacts { app: "desktop" | "web"; user?: { name: string } }

const FactsContext = createContext<AppFacts>({ app: "desktop" });
export const useAppFacts = () => useContext(FactsContext);

/** The root layout's providers, shared by both apps. */
export function AppProviders({ facts, children }: { facts: AppFacts; children: ReactNode }) {
	return (
		<ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
			<FactsContext.Provider value={facts}>{children}</FactsContext.Provider>
		</ThemeProvider>
	);
}
