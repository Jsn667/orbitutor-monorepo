/**
 * JS side of the local Expo module "PageReader" (ios/PageReaderModule.swift).
 * src/lib/page-fetch.ts is its only user (D-030).
 */
export type PageReadError =
	"bad-address" | "not-public" | "network" | "too-large" | "timeout" | "encoding" | "cancelled";

export type PageReadResult =
	| { status: number; contentType: string; location?: string; text: string }
	| { error: PageReadError };

export interface NativePageReader {
	/** Reads `https://<host><path>` one time and follows no redirect. */
	read(id: string, host: string, path: string, seconds: number): Promise<PageReadResult>;
	cancel(id: string): void;
}
