"use client";
/**
 * Hosted onboarding (WS10, docs/web-app/PLAN.md "Onboarding": one screen —
 * choose a provider → paste its key → Strong/Cheap/Vision filled with that
 * provider's recommended models, editable later in Settings → land in
 * /chat/new). Shown INSTEAD of the desktop's first-run gate (the setup CTA +
 * SetupDialog in new-session.tsx / home.tsx) through the shared UI's
 * Onboarding slot (hosted-app-facts.tsx), while the model slots are not
 * configured. The desktop never renders it.
 *
 * The flow (runOnboardingKey, pure over an injected fetch):
 *   1. paste hygiene on the client (the provider-key shape gate the server
 *      also applies: genericProviderKeyGuard, since validateKeyShape covers
 *      only the curated tool keys);
 *   2. PUT /api/keys/:envVar (the server re-applies the shape gate);
 *   3. the cheap check: GET /api/models must now list the provider as
 *      connected and offer its models. The keys API is shape-only by owner
 *      decision (no live pings), so this verifies the key reached the user's
 *      store and unlocked the catalog, not that the provider accepts it;
 *   4. the recommended slots (@orbitutor/core recommended-models), resolved
 *      against that live catalog, saved through PUT /api/settings/models.
 *      No recommendation (or catalog drift) → the ordinary model pickers
 *      (SetupDialog, which opens at its pickers stage once a key exists).
 *
 * The caller re-reads the catalog through the settings signal; once the
 * slots are configured it swaps this screen for the composer, which mounts
 * focused. Errors are this file's own copy, never server text.
 *
 * ChatGPT subscription: deferred (PLAN decisions log) → a disabled
 * "Connect ChatGPT" with "Coming soon" when the capability says so.
 */

import { useEffect, useRef, useState } from "react";
import {
	CUSTOM_PROVIDER,
	MODEL_SLOTS,
	RECOMMENDED_MODELS,
	genericProviderKeyGuard,
	resolveRecommendedSlots,
	type ModelCatalogResponse,
	type ModelsSettings,
} from "@orbitutor/core";
import { LhMark } from "@orbitutor/ui/components/lh-mark.tsx";
import { MenuShell } from "@orbitutor/ui/components/menu-shell.tsx";
import { SidebarToggle } from "@orbitutor/ui/components/sidebar.tsx";
import { SetupDialog } from "@orbitutor/ui/components/setup-dialog.tsx";
import { notifySettingsSaved } from "@orbitutor/ui/components/settings-signal.ts";
import { populateLevel } from "@orbitutor/ui/components/thinking-default.ts";
import { ProviderMenuList } from "@orbitutor/ui/components/settings/model-menu.tsx";
import { CUSTOM_PROVIDER_INFO, CustomEndpointSetup, type ProviderKeyInfo } from "@orbitutor/ui/components/settings/keys-section.tsx";
import { COMING_SOON } from "@orbitutor/ui/components/settings/subscription-connections.tsx";
import { useCapabilities } from "@orbitutor/ui/components/capabilities.tsx";
import { cn } from "@orbitutor/ui/lib/utils.ts";

/** PROVISIONAL copy (WS10 report, open question): every user-facing line of
 * the screen, in one place. */
export const ONBOARDING_COPY = {
	title: "Welcome to OrbiTutor",
	lead: "Connect an AI provider to start learning. Your key stays private to your account.",
	providerLabel: "Provider",
	otherProvider: "Other provider…",
	keyLabel: (provider: string) => `${provider} API key`,
	keyPlaceholder: "Paste your API key",
	continue: "Continue",
	saving: "Saving your key…",
	checking: "Checking your key…",
	filling: "Setting up your models…",
	done: "Opening your first session…",
	editableLater: "We pick recommended models for you. You can change them anytime in Settings.",
	pickModels: "Choose your models",
	pickModelsLead: "Your key is saved. Pick a model for each tier to finish.",
	chatgpt: "Connect ChatGPT",
	or: "or",
	errors: {
		shape: "That key looks incomplete. Paste the whole key, with no spaces.",
		rejected: "That key was not accepted. Check that you copied the whole key.",
		save: "We couldn't save your key. Try again.",
		unverified: "We saved your key but couldn't load models for it. Try again in a moment.",
		fill: "We couldn't save your model choices. Pick them yourself to finish.",
		roster: "We couldn't load the provider list. Reload the page to try again.",
	},
} as const;

export type OnboardingOutcome =
	| { kind: "shape" }
	| { kind: "rejected" }
	| { kind: "save-failed" }
	| { kind: "unverified" }
	/** Key saved and verified; no usable recommendation → model pickers. */
	| { kind: "pick" }
	/** Key saved; the model write failed → model pickers. */
	| { kind: "fill-failed" }
	| { kind: "filled"; models: ModelsSettings };

export type OnboardingStep = "saving" | "checking" | "filling";

/** Pure: the user-facing line for a failed outcome (null = not an error). */
export function onboardingError(outcome: OnboardingOutcome): string | null {
	switch (outcome.kind) {
		case "shape": return ONBOARDING_COPY.errors.shape;
		case "rejected": return ONBOARDING_COPY.errors.rejected;
		case "save-failed": return ONBOARDING_COPY.errors.save;
		case "unverified": return ONBOARDING_COPY.errors.unverified;
		case "fill-failed": return ONBOARDING_COPY.errors.fill;
		default: return null;
	}
}

/** The key → verify → fill pipeline. Never throws; every failure is an
 * outcome the screen maps to its own copy. */
export async function runOnboardingKey(
	provider: ProviderKeyInfo,
	rawValue: string,
	fetchLike: typeof fetch,
	onStep: (step: OnboardingStep) => void = () => {},
): Promise<OnboardingOutcome> {
	const value = rawValue.trim();
	if (!genericProviderKeyGuard(provider.envVar, value).ok) return { kind: "shape" };

	onStep("saving");
	const saved = await fetchLike(`/api/keys/${encodeURIComponent(provider.envVar)}`, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ value }),
	}).catch(() => null);
	if (!saved) return { kind: "save-failed" };
	if (saved.status === 400) return { kind: "rejected" };
	if (!saved.ok) return { kind: "save-failed" };

	onStep("checking");
	const catalog = await fetchLike("/api/models", { cache: "no-store" })
		.then((r) => (r.ok ? (r.json() as Promise<ModelCatalogResponse>) : null))
		.catch(() => null);
	const connected = !!catalog?.providers?.some((p) => p.id === provider.id && p.keyPresent);
	if (!catalog || !connected || !catalog.models.some((m) => m.provider === provider.id)) return { kind: "unverified" };

	const picks = resolveRecommendedSlots(provider.id, catalog.models);
	if (!picks) return { kind: "pick" };

	onStep("filling");
	const models: ModelsSettings = {};
	for (const slot of MODEL_SLOTS) {
		const entry = picks[slot];
		models[slot] = {
			model: { provider: entry.provider, id: entry.id },
			thinkingLevel: populateLevel(undefined, entry.supportedLevels),
		};
	}
	const put = await fetchLike("/api/settings/models", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(models),
	}).catch(() => null);
	if (!put || !put.ok) return { kind: "fill-failed" };
	return { kind: "filled", models };
}

/** Pure: the providers shown as one-click choices — those with a
 * recommendation, in the roster's order; the rest sit behind "Other". */
export function featuredProviders(roster: readonly ProviderKeyInfo[]): ProviderKeyInfo[] {
	return roster.filter((p) => Object.prototype.hasOwnProperty.call(RECOMMENDED_MODELS, p.id));
}

export function HostedOnboarding({ onDone }: { onDone?: () => void }) {
	const capabilities = useCapabilities();
	const [roster, setRoster] = useState<ProviderKeyInfo[] | null | "failed">(null);
	const [provider, setProvider] = useState<ProviderKeyInfo | null>(null);
	const [value, setValue] = useState("");
	const [step, setStep] = useState<OnboardingStep | "done" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [pickersOpen, setPickersOpen] = useState(false);
	const [needsPickers, setNeedsPickers] = useState(false);
	const otherRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		let cancelled = false;
		fetch("/api/keys")
			.then((r) => (r.ok ? (r.json() as Promise<{ providers?: ProviderKeyInfo[] }>) : Promise.reject(new Error("keys"))))
			.then((b) => { if (!cancelled) setRoster(b.providers ?? []); })
			.catch(() => { if (!cancelled) setRoster("failed"); });
		return () => { cancelled = true; };
	}, []);

	const list = Array.isArray(roster) ? roster : [];
	const featured = featuredProviders(list);
	const others = [
		...list.filter((p) => !featured.includes(p)),
		...(capabilities.customEndpoint === "on" ? [CUSTOM_PROVIDER_INFO] : []),
	];
	const busy = step !== null;
	const isCustom = provider?.id === CUSTOM_PROVIDER.id;

	const choose = (p: ProviderKeyInfo) => {
		setProvider(p);
		setMenuOpen(false);
		setError(null);
		setValue("");
	};

	const toPickers = () => {
		notifySettingsSaved("keys");
		setNeedsPickers(true);
		setPickersOpen(true);
	};

	async function submit() {
		if (!provider || busy || !value.trim()) return;
		setError(null);
		const outcome = await runOnboardingKey(provider, value, fetch, setStep);
		if (outcome.kind === "filled") {
			setStep("done");
			// The caller's catalog re-read swaps this screen for the composer.
			notifySettingsSaved("keys");
			notifySettingsSaved("models");
			onDone?.();
			return;
		}
		setStep(null);
		if (outcome.kind === "pick" || outcome.kind === "fill-failed") {
			setValue("");
			setError(onboardingError(outcome));
			toPickers();
			return;
		}
		setError(onboardingError(outcome));
	}

	const status = step === "saving" ? ONBOARDING_COPY.saving
		: step === "checking" ? ONBOARDING_COPY.checking
		: step === "filling" ? ONBOARDING_COPY.filling
		: step === "done" ? ONBOARDING_COPY.done
		: null;

	return (
		<div className="relative flex h-dvh min-w-0 flex-col" data-testid="hosted-onboarding">
			<header className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<div className="pointer-events-auto"><SidebarToggle /></div>
			</header>
			<div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-4 py-16 sm:items-center">
				<div className="flex w-full max-w-md flex-col gap-6">
					<div className="flex flex-col items-center gap-3 text-center">
						<LhMark className="size-10" />
						<h1 className="font-title text-3xl tracking-tight">{ONBOARDING_COPY.title}</h1>
						<p className="text-sm text-muted-foreground">{ONBOARDING_COPY.lead}</p>
					</div>

					<section className="flex flex-col gap-4 rounded-xl border bg-card p-5 shadow-sm" aria-label={ONBOARDING_COPY.providerLabel}>
						<div className="flex flex-col gap-2">
							<span className="font-ui text-xs text-muted-foreground">{ONBOARDING_COPY.providerLabel}</span>
							{roster === "failed" ? (
								<p role="alert" data-testid="onboarding-roster-error" className="text-xs text-error">{ONBOARDING_COPY.errors.roster}</p>
							) : (
								<div className="flex flex-wrap gap-2" data-testid="onboarding-providers">
									{featured.map((p) => (
										<button
											key={p.id}
											type="button"
											data-testid={`onboarding-provider-${p.id}`}
											aria-pressed={provider?.id === p.id}
											disabled={busy}
											onClick={() => choose(p)}
											className={cn(
												"rounded-md border px-3 py-1.5 font-ui text-xs transition-colors disabled:opacity-50",
												provider?.id === p.id
													? "border-foreground/60 bg-accent text-foreground"
													: "border-border bg-background text-foreground hover:border-muted-foreground/50 hover:bg-accent",
											)}
										>
											{p.label}
										</button>
									))}
									{others.length > 0 && (
										<div ref={otherRef} className="relative">
											<button
												type="button"
												data-testid="onboarding-provider-other"
												aria-expanded={menuOpen}
												disabled={busy}
												onClick={() => setMenuOpen((v) => !v)}
												className={cn(
													"rounded-md border px-3 py-1.5 font-ui text-xs transition-colors disabled:opacity-50",
													provider && !featured.includes(provider)
														? "border-foreground/60 bg-accent text-foreground"
														: "border-dashed border-border bg-background text-muted-foreground hover:text-foreground",
												)}
											>
												{provider && !featured.includes(provider) ? provider.label : ONBOARDING_COPY.otherProvider}
											</button>
											{menuOpen && (
												<MenuShell
													anchorRef={otherRef}
													testid="onboarding-provider-menu"
													onClose={() => { setMenuOpen(false); return "closed"; }}
													preferredSide="down"
													align="left"
													menuClass="flex w-[min(22rem,calc(100vw-2rem))] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ProviderMenuList providers={others} onPick={choose} />
												</MenuShell>
											)}
										</div>
									)}
								</div>
							)}
						</div>

						{provider && isCustom && (
							<CustomEndpointSetup onSaved={toPickers} />
						)}
						{provider && !isCustom && (
							<form
								className="flex flex-col gap-2"
								onSubmit={(e) => { e.preventDefault(); void submit(); }}
							>
								<label className="flex flex-col gap-2">
									<span className="font-ui text-xs text-muted-foreground">{ONBOARDING_COPY.keyLabel(provider.label)}</span>
									<input
										type="password"
										autoComplete="off"
										spellCheck={false}
										value={value}
										onChange={(e) => { setValue(e.target.value); setError(null); }}
										placeholder={ONBOARDING_COPY.keyPlaceholder}
										data-testid="onboarding-key-input"
										disabled={busy}
										autoFocus
										className="h-9 w-full rounded-md border border-border bg-background px-2.5 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/60"
									/>
								</label>
								<button
									type="submit"
									data-testid="onboarding-continue"
									disabled={busy || !value.trim()}
									className="h-9 rounded-md bg-primary px-3 font-ui text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
								>
									{ONBOARDING_COPY.continue}
								</button>
								<p className="text-xs text-muted-foreground">{ONBOARDING_COPY.editableLater}</p>
							</form>
						)}
						{status && <p role="status" data-testid="onboarding-status" className="text-xs text-muted-foreground">{status}</p>}
						{error && <p role="alert" data-testid="onboarding-error" className="text-xs text-error">{error}</p>}
						{needsPickers && !pickersOpen && (
							<div className="flex flex-col gap-2" data-testid="onboarding-pick">
								<p className="text-xs text-muted-foreground">{ONBOARDING_COPY.pickModelsLead}</p>
								<button
									type="button"
									data-testid="onboarding-pick-models"
									onClick={() => setPickersOpen(true)}
									className="h-9 rounded-md border border-border bg-background px-3 font-ui text-sm text-foreground transition-colors hover:bg-accent"
								>
									{ONBOARDING_COPY.pickModels}
								</button>
							</div>
						)}
					</section>

					{capabilities.chatgptSubscription === "coming-soon" && (
						<>
							<div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
								<span className="h-px flex-1 bg-border" />{ONBOARDING_COPY.or}<span className="h-px flex-1 bg-border" />
							</div>
							<button
								type="button"
								disabled
								aria-disabled="true"
								data-testid="onboarding-chatgpt"
								className="flex h-10 w-full cursor-not-allowed items-center justify-center gap-2 rounded-md border border-border bg-background px-3 font-ui text-sm text-muted-foreground"
							>
								{ONBOARDING_COPY.chatgpt}
								<span data-testid="onboarding-chatgpt-status" className="rounded-sm border border-border px-1.5 py-0.5 text-[10px] tracking-wide">{COMING_SOON}</span>
							</button>
						</>
					)}
				</div>
			</div>
			<SetupDialog
				open={pickersOpen}
				onClose={() => setPickersOpen(false)}
				onDone={() => {
					setPickersOpen(false);
					setStep("done");
					onDone?.();
				}}
			/>
		</div>
	);
}
