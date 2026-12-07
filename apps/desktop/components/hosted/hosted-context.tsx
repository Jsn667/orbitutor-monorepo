"use client";
/**
 * Hosted mode on the client (WS10). The root layout (WS14) wraps the app in
 * `<HostedProvider hosted={isHosted()}>`, outside `SidebarProvider`. Without
 * the provider (the desktop, every existing render test) `useHosted()` is
 * false and no hosted UI mounts: desktop behaviour is unchanged.
 *
 * `user` is optional: when the layout already read the session it can pass
 * the signed-in user's display fields; otherwise the account menu reads
 * Better Auth's `GET /api/auth/get-session` itself.
 */
import { createContext, useContext } from "react";
import { installBusyRetry } from "@orbitutor/ui/lib/busy-retry.ts";

/** The display fields of Better Auth's user row the UI shows. */
export interface HostedUser {
	name: string | null;
	email: string | null;
	image: string | null;
}

interface HostedValue {
	hosted: boolean;
	user?: HostedUser;
}

const Context = createContext<HostedValue>({ hosted: false });

export function HostedProvider({ hosted, user, children }: { hosted: boolean; user?: HostedUser; children: React.ReactNode }) {
	// Before any child effect fetches: busy 503s retry automatically (idempotent).
	if (hosted && typeof window !== "undefined") installBusyRetry(window);
	return <Context.Provider value={{ hosted, user }}>{children}</Context.Provider>;
}

export function useHosted(): boolean {
	return useContext(Context).hosted;
}

/** The session user handed down by the layout, when it passed one. */
export function useHostedSessionUser(): HostedUser | undefined {
	return useContext(Context).user;
}

/** Pure: Better Auth's get-session body → the display fields, or null when
 * signed out or malformed. Exported for tests. */
export function sessionUserFromBody(body: unknown): HostedUser | null {
	if (!body || typeof body !== "object") return null;
	const user = (body as { user?: unknown }).user;
	if (!user || typeof user !== "object") return null;
	const field = (key: string) => {
		const v = (user as Record<string, unknown>)[key];
		return typeof v === "string" && v.trim() ? v : null;
	};
	return { name: field("name"), email: field("email"), image: field("image") };
}
