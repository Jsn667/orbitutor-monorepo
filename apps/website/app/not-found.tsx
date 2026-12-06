import type { Metadata } from "next";

export const metadata: Metadata = {
	title: "Page not found · OrbiTutor",
	robots: { index: false },
};

export default function NotFound() {
	return (
		<main className="not-found wrap">
			<img src="/assets/orbitutor-logo.svg" alt="" width="96" height="96" />
			<h1>Page not found</h1>
			<p>This page does not exist.</p>
			<a className="btn btn-primary" href="/">
				Go to the home page
			</a>
		</main>
	);
}
