/**
 * The hosted-mode switch (web app, docs/web-app/PLAN.md). `ORBITUTOR_HOSTED=1`
 * turns this Next server into the multi-user web app; unset (the desktop and
 * every existing test) nothing hosted runs. Read live per call so a test can
 * flip it without re-importing modules.
 */
export function isHosted(): boolean {
	return process.env.ORBITUTOR_HOSTED === "1";
}
