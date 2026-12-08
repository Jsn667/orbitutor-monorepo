/** The update status snapshot the desktop shell pushes (electron/main.cjs),
 * typed on the preload bridge (window.lh, components/sidebar.tsx).
 * Observational only; never updater permission. */
export type UpdateState = {
	status: "idle" | "checking" | "downloading" | "up-to-date" | "downloaded" | "error" | "disabled";
	version: string | null;
	revision: number;
};
