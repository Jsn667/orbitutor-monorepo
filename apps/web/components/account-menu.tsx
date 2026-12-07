"use client";
/**
 * The hosted account menu (WS10), at the bottom of the sidebar: the signed-in
 * user's avatar, name and email, plus Export my data, Sign out and Delete
 * account (typed confirmation). The shared sidebar renders it through the
 * AccountMenu slot (hosted-app-facts.tsx).
 *
 * - Session: the layout's `HostedProvider user`, else Better Auth's
 *   `GET /api/auth/get-session` (no app API of our own).
 * - Sign out: `POST /api/auth/sign-out` (a same-origin fetch, so the browser
 *   sends the Origin header Better Auth and the CSRF guard check), then
 *   `/sign-in`.
 * - Export: `GET /api/account/export` (WS11), saved as a download.
 * - Delete: `POST /api/account/delete` (WS11), then `/sign-in`.
 * WS11's routes may be absent (404) while it lands: each action says so in
 * its own words. Server text is never shown.
 */

import { useEffect, useRef, useState } from "react";
import { DownloadIcon, LogOutIcon, Trash2Icon } from "lucide-react";
import { MenuShell } from "@orbitutor/ui/components/menu-shell.tsx";
import { HostDialog } from "@orbitutor/ui/components/host-dialog.tsx";
import { cn } from "@orbitutor/ui/lib/utils.ts";
import { sessionUserFromBody, useHostedSessionUser, type HostedUser } from "./hosted-context";

/** PROVISIONAL copy (WS10 report, open question). */
export const ACCOUNT_COPY = {
	menuLabel: "Account",
	export: "Export my data",
	exporting: "Preparing your export…",
	signOut: "Sign out",
	delete: "Delete account…",
	deleteHeading: "Delete your account?",
	deleteBody: "This permanently deletes your account and everything in it: sessions, your knowledge graph, uploads, settings and saved keys. This cannot be undone.",
	/** The user types their account email to confirm (WS11's delete contract). PROVISIONAL. */
	deletePrompt: (email: string) => `Type your account email (${email}) to confirm.`,
	deleteConfirm: "Delete account",
	deleting: "Deleting…",
	cancel: "Cancel",
	errors: {
		exportMissing: "Data export isn't available yet.",
		export: "We couldn't export your data. Try again.",
		signOut: "We couldn't sign you out. Try again.",
		deleteMissing: "Account deletion isn't available yet.",
		delete: "We couldn't delete your account. Try again.",
	},
} as const;

export type AccountAction = "export" | "signOut" | "delete";

/** Pure: the line for a failed action. `status` null = network failure. */
export function accountActionError(action: AccountAction, status: number | null): string {
	if (action === "export") return status === 404 ? ACCOUNT_COPY.errors.exportMissing : ACCOUNT_COPY.errors.export;
	if (action === "delete") return status === 404 ? ACCOUNT_COPY.errors.deleteMissing : ACCOUNT_COPY.errors.delete;
	return ACCOUNT_COPY.errors.signOut;
}

/** Pure: the typed confirmation matches (trimmed, case-insensitive). */
export function deleteConfirmed(typed: string, phrase: string): boolean {
	return typed.trim().toLowerCase() === phrase.toLowerCase();
}

/** Pure: the avatar's fallback letters (name first, else email). */
export function initials(user: HostedUser | null): string {
	const source = user?.name ?? user?.email ?? "";
	const words = source.replace(/@.*$/, "").split(/[\s._-]+/).filter(Boolean);
	const letters = words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? "").slice(0, 2);
	return letters.toUpperCase() || "?";
}

/** The download name from Content-Disposition, else a plain default. */
function downloadName(res: Response): string {
	const header = res.headers.get("content-disposition") ?? "";
	const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header);
	return match ? decodeURIComponent(match[1]!) : "orbitutor-export.zip";
}

function useSessionUser(): HostedUser | null {
	const given = useHostedSessionUser();
	const [fetched, setFetched] = useState<HostedUser | null>(null);
	useEffect(() => {
		if (given) return;
		let cancelled = false;
		fetch("/api/auth/get-session", { cache: "no-store" })
			.then((r) => (r.ok ? r.json() : null))
			.then((body) => { if (!cancelled) setFetched(sessionUserFromBody(body)); })
			.catch(() => {});
		return () => { cancelled = true; };
	}, [given]);
	return given ?? fetched;
}

export function Avatar({ user, className }: { user: HostedUser | null; className?: string }) {
	const [broken, setBroken] = useState(false);
	if (user?.image && !broken) {
		return (
			// eslint-disable-next-line @next/next/no-img-element -- a provider avatar URL, not a static asset
			<img
				src={user.image}
				alt=""
				referrerPolicy="no-referrer"
				onError={() => setBroken(true)}
				data-testid="account-avatar-image"
				className={cn("shrink-0 rounded-full object-cover", className)}
			/>
		);
	}
	return (
		<span aria-hidden="true" data-testid="account-avatar-initials" className={cn("flex shrink-0 items-center justify-center rounded-full bg-accent font-ui text-[10px] text-foreground", className)}>
			{initials(user)}
		</span>
	);
}

export function AccountMenu({ navigate = (url: string) => window.location.assign(url) }: { navigate?: (url: string) => void }) {
	const user = useSessionUser();
	const [menuOpen, setMenuOpen] = useState(false);
	const [deleteOpen, setDeleteOpen] = useState(false);
	const [busy, setBusy] = useState<AccountAction | null>(null);
	const [error, setError] = useState<string | null>(null);
	const anchorRef = useRef<HTMLDivElement>(null);
	const label = user?.name ?? user?.email ?? ACCOUNT_COPY.menuLabel;

	async function exportData() {
		setMenuOpen(false);
		setError(null);
		setBusy("export");
		try {
			const res = await fetch("/api/account/export", { cache: "no-store" }).catch(() => null);
			if (!res || !res.ok) {
				setError(accountActionError("export", res?.status ?? null));
				return;
			}
			const url = URL.createObjectURL(await res.blob());
			const a = document.createElement("a");
			a.href = url;
			a.download = downloadName(res);
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(() => URL.revokeObjectURL(url), 0);
		} catch {
			setError(accountActionError("export", null));
		} finally {
			setBusy(null);
		}
	}

	async function signOut() {
		setMenuOpen(false);
		setError(null);
		setBusy("signOut");
		const res = await fetch("/api/auth/sign-out", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		}).catch(() => null);
		if (!res || !res.ok) {
			setBusy(null);
			setError(accountActionError("signOut", res?.status ?? null));
			return;
		}
		navigate("/sign-in");
	}

	return (
		<div className="px-3 pb-3 pt-1" data-testid="account-menu">
			<div ref={anchorRef}>
				<button
					type="button"
					data-testid="account-menu-trigger"
					aria-expanded={menuOpen}
					aria-haspopup="menu"
					disabled={busy !== null}
					onClick={() => setMenuOpen((v) => !v)}
					className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-60"
				>
					<Avatar user={user} className="size-6" />
					<span className="min-w-0 flex-1 truncate text-xs text-foreground" data-testid="account-name">{label}</span>
				</button>
			</div>
			{busy === "export" && <p role="status" className="mt-1 px-2 text-xs text-muted-foreground">{ACCOUNT_COPY.exporting}</p>}
			{error && <p role="alert" data-testid="account-error" className="mt-1 px-2 text-xs text-error">{error}</p>}
			{menuOpen && (
				<MenuShell
					anchorRef={anchorRef}
					testid="account-menu-list"
					onClose={() => { setMenuOpen(false); return "closed"; }}
					preferredSide="up"
					align="left"
					menuClass="flex w-64 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					{user?.email && (
						<div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5" data-testid="account-identity">
							<Avatar user={user} className="size-7" />
							<span className="flex min-w-0 flex-col">
								{user.name && <span className="truncate text-foreground">{user.name}</span>}
								<span className="truncate text-muted-foreground" data-testid="account-email">{user.email}</span>
							</span>
						</div>
					)}
					{user?.email && <div className="my-0.5 border-t border-border/60" aria-hidden="true" />}
					<button type="button" data-testid="account-export" onClick={() => void exportData()}
						className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent">
						<DownloadIcon className="size-3.5" aria-hidden="true" />{ACCOUNT_COPY.export}
					</button>
					<button type="button" data-testid="account-sign-out" onClick={() => void signOut()}
						className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent">
						<LogOutIcon className="size-3.5" aria-hidden="true" />{ACCOUNT_COPY.signOut}
					</button>
					<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
					<button type="button" data-testid="account-delete" onClick={() => { setMenuOpen(false); setError(null); setDeleteOpen(true); }}
						className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-destructive">
						<Trash2Icon className="size-3.5" aria-hidden="true" />{ACCOUNT_COPY.delete}
					</button>
				</MenuShell>
			)}
			<DeleteAccountDialog open={deleteOpen} email={user?.email ?? null} onClose={() => setDeleteOpen(false)} onDeleted={() => navigate("/sign-in")} />
		</div>
	);
}

export function DeleteAccountDialog({ open, email, onClose, onDeleted }: { open: boolean; email: string | null; onClose: () => void; onDeleted: () => void }) {
	const [typed, setTyped] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (!open) { setTyped(""); setBusy(false); setError(null); }
	}, [open]);
	// Without a known email there is nothing to confirm against: the button stays disabled.
	const confirmed = email !== null && deleteConfirmed(typed, email);

	async function run() {
		if (!confirmed || busy) return;
		setBusy(true);
		setError(null);
		const res = await fetch("/api/account/delete", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ confirm: typed.trim() }),
		}).catch(() => null);
		if (!res || !res.ok) {
			setBusy(false);
			setError(accountActionError("delete", res?.status ?? null));
			return;
		}
		onDeleted();
	}

	return (
		<HostDialog
			open={open}
			aria-label={ACCOUNT_COPY.deleteHeading}
			onClose={() => { if (busy) return "blocked"; onClose(); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80 px-4" }}
			frame={<div data-testid="delete-account-dialog" onClick={(e) => e.stopPropagation()}
				className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl" />}
		>
			<form onSubmit={(e) => { e.preventDefault(); void run(); }}>
				<h2 className="text-sm font-semibold text-destructive">{ACCOUNT_COPY.deleteHeading}</h2>
				<p className="mt-2 text-sm text-muted-foreground">{ACCOUNT_COPY.deleteBody}</p>
				<label className="mt-4 flex flex-col gap-1.5">
					<span className="text-xs text-foreground">{ACCOUNT_COPY.deletePrompt(email ?? "")}</span>
					<input
						type="text"
						autoComplete="off"
						spellCheck={false}
						value={typed}
						disabled={busy}
						onChange={(e) => setTyped(e.target.value)}
						data-testid="delete-account-input"
						className="h-8 rounded-sm border border-border bg-background px-2 font-mono text-xs text-foreground outline-none focus:border-muted-foreground/60"
					/>
				</label>
				{error && <p role="alert" data-testid="delete-account-error" className="mt-3 text-xs text-error">{error}</p>}
				<div className="mt-4 flex justify-end gap-2">
					<button type="button" data-testid="delete-account-cancel" onClick={onClose} disabled={busy}
						className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40">
						{ACCOUNT_COPY.cancel}
					</button>
					<button type="submit" data-testid="delete-account-confirm" disabled={!confirmed || busy}
						className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40">
						{busy ? ACCOUNT_COPY.deleting : ACCOUNT_COPY.deleteConfirm}
					</button>
				</div>
			</form>
		</HostDialog>
	);
}
