import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import "./globals.css";

const TITLE = "OrbiTutor: an open-source tutor for your Mac and iPhone";

export const metadata: Metadata = {
	metadataBase: new URL("https://orbitutor.com"),
	title: TITLE,
	description:
		"OrbiTutor plans each lesson from what you already understand, teaches one step at a time and keeps what you learn. Open source, for Mac and iPhone.",
	referrer: "no-referrer",
	icons: {
		icon: [
			{ url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
			{ url: "/favicon.svg", type: "image/svg+xml" },
		],
	},
	openGraph: {
		type: "website",
		url: "https://orbitutor.com/",
		siteName: "OrbiTutor",
		title: TITLE,
		description:
			"OrbiTutor plans each lesson from what you already understand, teaches one step at a time and keeps what you learn.",
	},
};

export const viewport: Viewport = {
	colorScheme: "light dark",
	themeColor: [
		{ media: "(prefers-color-scheme: light)", color: "#faf9f5" },
		{ media: "(prefers-color-scheme: dark)", color: "#141414" },
	],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// Render per request: the CSP nonce from proxy.ts is new on each request,
	// and Next adds it to its own scripts only on a dynamic render.
	await connection();
	return (
		<html lang="en">
			<body>{children}</body>
		</html>
	);
}
