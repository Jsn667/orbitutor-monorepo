"use client";

import { useEffect, useSyncExternalStore } from "react";
import { uploadPolicy, uploadsAvailable, subscribeUploads } from "#ui/lib/uploads.ts";

/** Mounted by an app that offers uploads (WS6; the web app): asks the server once whether
 * uploads are available, which turns on the upload path of the attach
 * button, the file drop zone and notes import. Renders nothing. */
export function UploadsProbe() {
	useEffect(() => { void uploadPolicy(); }, []);
	return null;
}

/** True once the probe confirmed uploads and there is no desktop bridge. */
export function useUploads(): boolean {
	return useSyncExternalStore(subscribeUploads, () => uploadsAvailable() && !window.lh, () => false);
}
