/**
 * The native guards of the app (modules/app-guards, D-018, D-028). They start
 * with the app. JS only asks if the network of the pages is limited.
 */
import { requireOptionalNativeModule } from "expo-modules-core";

import type { NativeAppGuards } from "../../modules/app-guards/src";

/** False before iOS 17, and in a build with no guards. */
export const pagesLimited = (): boolean =>
	requireOptionalNativeModule<NativeAppGuards>("AppGuards")?.pagesLimited === true;
