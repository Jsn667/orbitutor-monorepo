/** JS side of the local Expo module "AppGuards" (ios/AppGuardsModule.swift). */
export interface NativeAppGuards {
	/** True when a page of a lesson can reach only the CDN hosts (iOS 17 and later). */
	readonly pagesLimited: boolean;
}
