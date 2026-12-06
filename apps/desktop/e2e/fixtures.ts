/**
 * Playwright fixtures for the hosted suites.
 *
 * `stack` is worker-scoped and lazy: it boots only when a test that uses it
 * actually runs, so fixme'd tests cost nothing. The hosted project runs one
 * worker, so the stack boots once per run.
 */
import { test as base, expect } from "@playwright/test";
import { ApiClient, signIn } from "./lib/http-client.ts";
import { USER_A, USER_B, type MockUser } from "./stack/mock-oidc.ts";
import { startStack, type Stack } from "./stack/stack.ts";

export interface Fixtures {
	/** Sign a user in over HTTP; returns their API client. */
	login: (user: MockUser) => Promise<ApiClient>;
	/** An API client with no session. */
	anon: ApiClient;
}

export const test = base.extend<Fixtures, { stack: Stack }>({
	stack: [
		async ({}, use) => {
			const stack = await startStack({ apps: true, users: [USER_A, USER_B] });
			try {
				await use(stack);
			} finally {
				await stack.stop();
			}
		},
		{ scope: "worker", timeout: 600_000 },
	],
	baseURL: async ({ stack }, use) => use(stack.url),
	login: async ({ stack }, use) => {
		await use(async (user) => (await signIn(stack.url, stack.oidc, user)).client);
	},
	anon: async ({ stack }, use) => use(new ApiClient(stack.url)),
});

export { expect, USER_A, USER_B };
