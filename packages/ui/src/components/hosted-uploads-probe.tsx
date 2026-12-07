"use client";

import { useEffect, useSyncExternalStore } from "react";
import { hostedUploadPolicy, hostedUploadsAvailable, subscribeHostedUploads } from "#ui/lib/hosted-uploads.ts";

/** Mounted by the hosted shell only (WS6): asks the server once whether
 * uploads are available, which turns on the upload path of the attach
 * button, the file drop zone and notes import. Renders nothing. */
export function HostedUploadsProbe() {
	useEffect(() => { void hostedUploadPolicy(); }, []);
	return null;
}

/** True once the probe confirmed hosted uploads and there is no desktop bridge. */
export function useHostedUploads(): boolean {
	return useSyncExternalStore(subscribeHostedUploads, () => hostedUploadsAvailable() && !window.lh, () => false);
}
