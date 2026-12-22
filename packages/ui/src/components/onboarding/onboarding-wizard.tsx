"use client";
/**
 * The onboarding wizard (slice L7, docs/practice/PLAN.md 4.10): a full-screen
 * page flow at the first start, one step on each page, with Back and Skip on
 * each page. It is the one first-run flow of the desktop and the web app.
 *
 * - OnboardingHost (mounted once by AppShell) reads the settings record and
 *   the model catalog, and opens the wizard when `onboardingDue` says so, or
 *   when Settings asks ("Run setup again", onboarding-signal.ts).
 * - The wizard stores only "done" (Next) or "skipped" (Skip) for each page,
 *   in the `onboarding` settings section. Back stores nothing.
 * - The pages come from @orbitutor/core `onboardingPages`: the phone page
 *   shows only when the app fills the PhonePairing slot (the desktop).
 *
 * After Skip, the existing setup gate (the setup call to action and dialog on
 * Home and New session) still stops a lesson without models.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
	firstOpenPage,
	onboardingDue,
	onboardingPages,
	withPageStatus,
	type OnboardingPageId,
	type OnboardingPageStatus,
	type OnboardingSettings,
} from "@orbitutor/core";
import { HostDialog } from "#ui/components/host-dialog.tsx";
import { useModelCatalog } from "#ui/components/model-catalog.ts";
import { savedSlotsConfigured } from "#ui/components/setup-cta.tsx";
import { notifySettingsSaved } from "#ui/components/settings-signal.ts";
import { useAppSlots } from "#ui/providers.tsx";
import { cn } from "#ui/lib/utils.ts";
import { ONBOARDING_COPY, OnboardingPageBody, pageCopy } from "./onboarding-pages.tsx";
import { onOpenOnboarding } from "./onboarding-signal.ts";

/** Where "Start your first lesson" goes: the composer of a new lesson. */
export const FIRST_LESSON_PATH = "/chat/new";

/** AppShell's mount: the host with the app router. */
export function AppOnboarding() {
	const router = useRouter();
	return <OnboardingHost navigate={(path) => router.push(path)} />;
}

export function OnboardingHost({ navigate }: { navigate: (path: string) => void }) {
	const { PhonePairing } = useAppSlots();
	const pages = useMemo(() => onboardingPages({ phone: !!PhonePairing }), [PhonePairing]);
	const { catalog } = useModelCatalog();
	/** undefined = loading; null = the record could not load (no wizard). */
	const [section, setSection] = useState<OnboardingSettings | null | undefined>(undefined);
	const [page, setPage] = useState<number | null>(null);
	const decided = useRef(false);

	useEffect(() => {
		let alive = true;
		fetch("/api/settings")
			.then((r) => (r.ok ? (r.json() as Promise<{ settings?: { onboarding?: OnboardingSettings } | null }>) : Promise.reject(new Error(`status ${r.status}`))))
			.then((body) => { if (alive) setSection(body.settings?.onboarding ?? {}); })
			.catch(() => { if (alive) setSection(null); });
		return () => { alive = false; };
	}, []);

	// Decide once per app start, when the record and the catalog are known.
	useEffect(() => {
		if (decided.current || section === undefined || !catalog) return;
		decided.current = true;
		if (section && onboardingDue(section, savedSlotsConfigured(catalog.slots), pages)) setPage(firstOpenPage(section, pages));
	}, [section, catalog, pages]);

	useEffect(() => onOpenOnboarding(() => { decided.current = true; setPage(0); }), []);

	const save = useCallback(async (id: OnboardingPageId, status: OnboardingPageStatus): Promise<boolean> => {
		const next = withPageStatus(section ?? undefined, id, status);
		const res = await fetch("/api/settings/onboarding", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(next),
		}).catch(() => null);
		if (!res?.ok) return false;
		setSection(next);
		notifySettingsSaved("onboarding");
		return true;
	}, [section]);

	if (page === null) return null;
	return (
		<OnboardingWizard
			pages={pages}
			index={page}
			ready={!!catalog && savedSlotsConfigured(catalog.slots)}
			access={catalog ? catalog.providers.some((p) => p.keyPresent) : undefined}
			onIndex={setPage}
			onSave={save}
			onFinish={(lesson) => {
				setPage(null);
				if (lesson) navigate(FIRST_LESSON_PATH);
			}}
		/>
	);
}

/** Pure: whether Next is on for a page. Only model access and model slots
 *  wait for something; the optional pages never block. */
export function nextAllowed(page: OnboardingPageId, state: { access: boolean; ready: boolean }): boolean {
	if (page === "access") return state.access;
	if (page === "models") return state.ready;
	return true;
}

export function OnboardingWizard({
	pages,
	index,
	ready,
	access,
	onIndex,
	onSave,
	onFinish,
}: {
	pages: readonly OnboardingPageId[];
	index: number;
	/** The model slots are configured. */
	ready: boolean;
	/** A provider key or a subscription gives model access; undefined while the catalog loads. */
	access: boolean | undefined;
	onIndex: (index: number) => void;
	onSave: (page: OnboardingPageId, status: OnboardingPageStatus) => Promise<boolean>;
	/** The wizard is over; `lesson` = open the first lesson. */
	onFinish: (lesson: boolean) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const page = pages[index]!;
	const last = index === pages.length - 1;
	const copy = pageCopy(page);
	const needed = page === "access" ? ONBOARDING_COPY.access.needed : page === "models" ? ONBOARDING_COPY.models.needed : null;
	const allowed = nextAllowed(page, { access: !!access, ready });

	async function complete(status: OnboardingPageStatus) {
		if (busy) return;
		setBusy(true);
		setError(null);
		const saved = await onSave(page, status);
		setBusy(false);
		if (!saved) { setError(ONBOARDING_COPY.saveFailed); return; }
		if (last) onFinish(status === "done" && ready);
		else onIndex(index + 1);
	}

	const primary = !last ? ONBOARDING_COPY.next : ready ? ONBOARDING_COPY.lesson.start : ONBOARDING_COPY.lesson.finish;
	const button = "h-9 rounded-md px-4 font-ui text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40";
	return (
		<HostDialog
			open
			// Full screen: Back and Skip are the ways out, not Escape.
			onClose={() => "blocked"}
			aria-labelledby="onboarding-title"
			backdropProps={{ className: "fixed inset-0 z-50 bg-background", "data-testid": "onboarding-backdrop" }}
			frame={<div data-testid="onboarding-wizard" className="flex h-dvh w-full flex-col" />}
		>
			<div className="flex min-h-0 flex-1 justify-center overflow-y-auto px-4 py-12">
				<div className="flex w-full max-w-xl flex-col gap-6">
					<header className="flex flex-col gap-2">
						<p data-testid="onboarding-step" className="font-ui text-xs text-muted-foreground">{ONBOARDING_COPY.step(index, pages.length)}</p>
						<div className="flex gap-1" aria-hidden="true">
							{pages.map((id, i) => <span key={id} className={cn("h-1 flex-1 rounded-full", i <= index ? "bg-foreground/70" : "bg-border")} />)}
						</div>
						<h1 id="onboarding-title" className="mt-2 font-title text-3xl tracking-tight">{copy.title}</h1>
						<p className="text-sm text-muted-foreground">{copy.lead}</p>
					</header>
					<section key={page} className="flex flex-col gap-4">
						<OnboardingPageBody page={page} ready={ready} access={access} onModelsDone={() => void complete("done")} />
					</section>
				</div>
			</div>
			<footer className="flex shrink-0 justify-center border-t border-border px-4 py-3">
				<div className="flex w-full max-w-xl flex-col gap-2">
					{error && <p role="alert" data-testid="onboarding-error" className="text-xs text-error">{error}</p>}
					{needed && !allowed && <p data-testid="onboarding-needed" className="text-xs text-muted-foreground">{needed}</p>}
					<div className="flex items-center gap-2">
						<button type="button" data-testid="onboarding-back" disabled={busy || index === 0} onClick={() => { setError(null); onIndex(index - 1); }}
							className={cn(button, "border border-border bg-background text-foreground hover:bg-accent")}>{ONBOARDING_COPY.back}</button>
						<button type="button" data-testid="onboarding-skip" disabled={busy} onClick={() => void complete("skipped")}
							className={cn(button, "ml-auto text-muted-foreground hover:text-foreground")}>{ONBOARDING_COPY.skip}</button>
						<button type="button" data-testid="onboarding-next" disabled={busy || !allowed} onClick={() => void complete("done")}
							className={cn(button, "bg-primary text-primary-foreground hover:opacity-90")}>{primary}</button>
					</div>
				</div>
			</footer>
		</HostDialog>
	);
}
