import type { Metadata } from "next";

export const metadata: Metadata = {
	alternates: { canonical: "https://orbitutor.com/" },
};

export default function Home() {
	return (
		<>
			<a className="skip" href="#main">
				Skip to the content
			</a>
			<header className="nav">
				<div className="wrap nav-row">
					<a className="brand" href="#top" aria-label="OrbiTutor, top of the page">
						<img src="/assets/orbitutor-logo.svg" alt="" width="32" height="32" />{" "}
						<span>OrbiTutor</span>
					</a>
					<nav aria-label="Sections">
						<ul className="nav-links">
							<li>
								<a href="#how">How it works</a>
							</li>
							<li>
								<a href="#about">About</a>
							</li>
							<li>
								<a href="https://app.orbitutor.com/sign-in">Sign in</a>
							</li>
							<li>
								<a href="#download" className="nav-cta">
									Download
								</a>
							</li>
						</ul>
					</nav>
				</div>
			</header>
			<main id="main">
				<section className="hero" id="top">
					<div className="wrap hero-grid">
						<div className="hero-copy">
							<p className="eyebrow">Open source · Mac and iPhone</p>
							<h1>A tutor that starts from what you already know.</h1>
							<p className="lede">
								OrbiTutor finds where your understanding ends, plans a path to your goal and teaches
								it one step at a time. Start a lesson on your Mac. Continue it on your iPhone.
							</p>
							<div className="actions">
								<a className="btn btn-primary" href="#download">
									Get OrbiTutor
								</a>{" "}
								<a className="btn btn-quiet" href="https://app.orbitutor.com/sign-in">
									Use on the web
								</a>{" "}
								<a className="btn btn-quiet" href="https://github.com/Jsn667/orbitutor-monorepo">
									View the source
								</a>
							</div>
						</div>
						<div className="hero-art" aria-hidden="true">
							<svg className="orbits" viewBox="0 0 400 400">
								<ellipse cx="200" cy="200" rx="190" ry="78" transform="rotate(-24 200 200)" />
								<ellipse cx="200" cy="200" rx="160" ry="120" transform="rotate(32 200 200)" />
								<circle className="dot dot-a" cx="374" cy="125" r="5" />
								<circle className="dot dot-b" cx="80" cy="320" r="4" />
							</svg>
							<img
								className="hero-logo"
								src="/assets/orbitutor-logo.svg"
								alt=""
								width="220"
								height="220"
							/>
						</div>
					</div>
				</section>
				<section className="section" id="how" aria-labelledby="how-title">
					<div className="wrap">
						<p className="eyebrow">How it works</p>
						<h2 id="how-title">One lesson, four steps.</h2>
						<ol className="steps">
							<li>
								<span className="step-num">1</span>
								<h3>Find the starting point</h3>
								<p>
									A few short questions show what you already understand. Your confidence and your
									own words count, not only right or wrong.
								</p>
							</li>
							<li>
								<span className="step-num">2</span>
								<h3>Map the path</h3>
								<p>
									OrbiTutor builds a plan from your starting point to your goal. You can see the
									plan, and it changes when you do.
								</p>
							</li>
							<li>
								<span className="step-num">3</span>
								<h3>Learn step by step</h3>
								<p>
									Each idea builds on one that you already have. You predict, you read, and you
									check. A confusion gets fixed before the next step.
								</p>
							</li>
							<li>
								<span className="step-num">4</span>
								<h3>Practice until it sticks</h3>
								<p>
									Practice sessions give new problems that need the right idea at the right time.
									What you learn goes into a knowledge graph for the next lesson.
								</p>
							</li>
						</ol>
					</div>
				</section>
				<section className="section section-panel" aria-labelledby="devices-title">
					<div className="wrap split">
						<div>
							<p className="eyebrow">Mac and iPhone</p>
							<h2 id="devices-title">Your Mac teaches. Your iPhone comes along.</h2>
						</div>
						<ul className="facts">
							<li>
								<h3>The Mac app runs the lessons</h3>
								<p>Your courses, sessions and knowledge graph stay in a folder on your Mac.</p>
							</li>
							<li>
								<h3>The iPhone app pairs with your Mac</h3>
								<p>
									Scan a code on the Mac once. Then read, answer and explore your graph from your
									phone, on your own network.
								</p>
							</li>
							<li>
								<h3>Bring your own AI model</h3>
								<p>
									Use an API key, a supported subscription or a local model server. There is no
									OrbiTutor account and no subscription.
								</p>
							</li>
						</ul>
					</div>
				</section>
				<section className="section" id="download" aria-labelledby="download-title">
					<div className="wrap">
						<p className="eyebrow">Download</p>
						<h2 id="download-title">Get OrbiTutor</h2>
						<p className="section-lede">
							The desktop app is free and open source. Choose your platform below.
						</p>
						<p className="release-line">
							<span className="badge" data-release-version="">
								v0.9.0
							</span>{" "}
							<a
								className="link"
								href="https://github.com/Jsn667/orbitutor-monorepo/releases/tag/v0.9.0"
							>
								Release notes
							</a>{" "}
							<a className="link" href="https://github.com/Jsn667/orbitutor-monorepo/releases">
								All releases on GitHub
							</a>
						</p>
						<ul className="downloads" aria-label="Desktop downloads">
							<li className="download">
								<h3>macOS · Apple Silicon</h3>
								<p className="card-meta">arm64 · DMG</p>
								<a
									className="btn btn-primary"
									data-download="mac-arm64"
									aria-label="Download DMG for Apple Silicon Macs"
									href="https://github.com/Jsn667/orbitutor-monorepo/releases/download/v0.9.0/OrbiTutor-0.9.0-arm64.dmg"
								>
									Download DMG
								</a>
							</li>
							<li className="downloads-more-item">
								<details className="downloads-more">
									<summary>More versions</summary>
									<ul className="downloads-rest">
										<li className="download">
											<h3>macOS · Intel</h3>
											<p className="card-meta">x64 · DMG</p>
											<a
												className="btn btn-primary"
												data-download="mac-x64"
												aria-label="Download DMG for Intel Macs"
												href="https://github.com/Jsn667/orbitutor-monorepo/releases/download/v0.9.0/OrbiTutor-0.9.0-x64.dmg"
											>
												Download DMG
											</a>
										</li>
										<li className="download">
											<h3>Windows</h3>
											<p className="card-meta">x64 · installer</p>
											<a
												className="btn btn-primary"
												data-download="windows-x64"
												aria-label="Download installer for Windows"
												href="https://github.com/Jsn667/orbitutor-monorepo/releases/download/v0.9.0/OrbiTutor-0.9.0-x64-setup.exe"
											>
												Download installer
											</a>
										</li>
										<li className="download">
											<h3>Linux · AppImage</h3>
											<p className="card-meta">x64 · recommended</p>
											<a
												className="btn btn-primary"
												data-download="linux-appimage"
												aria-label="Download AppImage for Linux"
												href="https://github.com/Jsn667/orbitutor-monorepo/releases/download/v0.9.0/OrbiTutor-0.9.0-x86_64.AppImage"
											>
												Download AppImage
											</a>
										</li>
										<li className="download">
											<h3>Linux · Debian/Ubuntu</h3>
											<p className="card-meta">x64 · .deb</p>
											<a
												className="btn btn-primary"
												data-download="linux-deb"
												aria-label="Download .deb for Debian and Ubuntu"
												href="https://github.com/Jsn667/orbitutor-monorepo/releases/download/v0.9.0/OrbiTutor-0.9.0-amd64.deb"
											>
												Download .deb
											</a>
										</li>
									</ul>
								</details>
							</li>
						</ul>
						<ul className="install-notes" aria-label="Install notes">
							<li>
								Which Mac do you have? Open the Apple menu, then About This Mac. "Chip: Apple M…" is
								Apple Silicon. "Processor: Intel" is Intel.
							</li>
							<li>The Mac apps are signed with a Developer ID and notarized by Apple.</li>
							<li>
								The Windows installer is not signed. Windows SmartScreen can show a warning. Select
								More info, then Run anyway.
							</li>
							<li>
								Before you open the AppImage, make it executable:{" "}
								<code>chmod +x OrbiTutor-*.AppImage</code>
							</li>
							<li>The installed app checks for updates and installs them when you quit it.</li>
						</ul>
						<div className="cards">
							<article className="card">
								<div className="card-head">
									<h3>Run it from the source</h3>
								</div>
								<p className="card-meta">macOS, Windows, Linux</p>
								<p>You can also run the desktop app from its source code.</p>
								<details className="source">
									<summary>Show the commands</summary>
									<p>You need Git and Node.js. Run these commands in a terminal:</p>
									<pre tabIndex={0} aria-label="Commands to run the desktop app from the source">
										<code>{`git clone https://github.com/Jsn667/orbitutor-monorepo.git
cd orbitutor-monorepo
npm ci
npm run plugins:setup -w apps/desktop
npm run dev:desktop`}</code>
									</pre>
								</details>
								<div className="card-actions">
									<a
										className="btn btn-quiet"
										href="https://github.com/Jsn667/orbitutor-monorepo/tree/main/apps/desktop"
									>
										Source on GitHub
									</a>
								</div>
							</article>
							<article className="card">
								<div className="card-head">
									<h3>OrbiTutor for iPhone</h3>
									<span className="badge">Coming soon</span>
								</div>
								<p className="card-meta">iOS · needs the Mac app</p>
								<p>The app is not on the App Store yet.</p>
								<details className="source">
									<summary>Build it from the source</summary>
									<p>
										You need a Mac with Xcode. The iPhone app and the Mac app are in the same
										repository. The setup guide gives the steps.
									</p>
								</details>
								<div className="card-actions">
									<a
										className="btn btn-primary"
										href="https://github.com/Jsn667/orbitutor-monorepo/tree/main/apps/mobile"
									>
										Source on GitHub
									</a>{" "}
									<a
										className="link"
										href="https://github.com/Jsn667/orbitutor-monorepo/blob/main/apps/mobile/docs/SETUP.md"
									>
										Setup guide
									</a>
								</div>
							</article>
						</div>
					</div>
				</section>
				<section className="section section-panel" id="about" aria-labelledby="about-title">
					<div className="wrap about">
						<div>
							<p className="eyebrow">About</p>
							<h2 id="about-title">Built on LearnHarness</h2>
						</div>
						<div className="about-body">
							<p>
								OrbiTutor is based on <a href="https://learnharness.ai">LearnHarness</a>, the
								open-source learning app by Amos Blomqvist. The way OrbiTutor teaches comes from
								LearnHarness: the measure, plan, teach and practice loop, and the knowledge graph
								that carries what you learn.
							</p>
							<p>
								OrbiTutor extends that work. It adds an iPhone app that pairs with the Mac, and more
								changes on top. It follows each LearnHarness release and keeps the same open-source
								license.
							</p>
							<p>
								Thank you to Amos Blomqvist and the LearnHarness contributors. OrbiTutor is an
								independent project. The LearnHarness project does not make or endorse it.
							</p>
							<p className="about-links">
								<a className="link" href="https://learnharness.ai">
									learnharness.ai
								</a>{" "}
								<a className="link" href="https://github.com/amosblomqvist/learnharness">
									LearnHarness on GitHub
								</a>
							</p>
						</div>
					</div>
				</section>
			</main>
			<footer className="footer">
				<div className="wrap footer-grid">
					<div className="footer-brand">
						<img src="/assets/orbitutor-logo.svg" alt="" width="28" height="28" />{" "}
						<span>OrbiTutor</span>
					</div>
					<div className="footer-notice">
						<p>
							OrbiTutor is free software under the{" "}
							<a href="https://www.gnu.org/licenses/agpl-3.0.html">
								GNU Affero General Public License, version 3 only
							</a>{" "}
							(AGPL-3.0-only). Get the complete source code for the{" "}
							<a href="https://github.com/Jsn667/orbitutor-monorepo/tree/main/apps/desktop">
								Mac app
							</a>{" "}
							and the{" "}
							<a href="https://github.com/Jsn667/orbitutor-monorepo/tree/main/apps/mobile">
								iPhone app
							</a>{" "}
							on GitHub.
						</p>
						<p>
							Based on <a href="https://github.com/amosblomqvist/learnharness">LearnHarness</a>,
							copyright Amos Blomqvist and the LearnHarness contributors. Changes copyright the
							OrbiTutor contributors.
						</p>
						<p>
							Made by Christian Gonzalez Lopez.{" "}
							<a href="https://www.christiangonzalezlopez.com">More projects by Christian</a>.
						</p>
						<p>This site uses no cookies, no tracking and no external fonts or scripts.</p>
					</div>
				</div>
			</footer>
		</>
	);
}
