/**
 * The app router that Next gives the chat page, for tests that render a
 * part of the page alone (the plan popup's practice buttons call
 * useRouter). `pushes` records each push.
 */
import { startTransition, use, useMemo, useState, type ReactNode } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";

export function testRouter() {
	const pushes: string[] = [];
	const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push(href: string) { pushes.push(href); }, replace() {}, async prefetch() {} };
	return { pushes, router };
}

export function TestRouter({ children, router = testRouter().router }: { children: ReactNode; router?: ReturnType<typeof testRouter>["router"] }) {
	return <AppRouterContext.Provider value={router}>{children}</AppRouterContext.Provider>;
}

/**
 * A router that navigates as Next does: a push starts a transition that waits
 * for the new page, and the old page stays on the screen until `page` ends.
 */
export function SlowRouter({ children, pushes, page }: { children: ReactNode; pushes: string[]; page: Promise<void> }) {
	const [next, setNext] = useState<Promise<void> | null>(null);
	if (next) use(next);
	const router = useMemo(() => ({
		...testRouter().router,
		push(href: string) {
			pushes.push(href);
			startTransition(() => setNext(page));
		},
	}), [pushes, page]);
	return <AppRouterContext.Provider value={router}>{children}</AppRouterContext.Provider>;
}
