/**
 * React access to the phone's onboarding record (slice L8, D-029). One store
 * for the app, read once at start from the Keychain.
 */
import * as SecureStore from "expo-secure-store";
import {
	createContext,
	use,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from "react";

import { createOnboardingStore, type OnboardingSnapshot, type OnboardingStore } from "./onboarding";

const KEY = "lh.onboarding.v1";
const OPTIONS: SecureStore.SecureStoreOptions = {
	keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const OnboardingContext = createContext<OnboardingStore | null>(null);

export function OnboardingProvider({ children }: { children: ReactNode }) {
	const [store] = useState(() =>
		createOnboardingStore({
			read: () => SecureStore.getItemAsync(KEY, OPTIONS),
			write: (value) => SecureStore.setItemAsync(KEY, value, OPTIONS),
		}),
	);
	const loaded = useRef(false);
	useEffect(() => {
		if (loaded.current) return;
		loaded.current = true;
		// load() never rejects: a failed read marks the snapshot.
		void store.load();
	}, [store]);
	return <OnboardingContext value={store}>{children}</OnboardingContext>;
}

export function useOnboarding(): { snapshot: OnboardingSnapshot; store: OnboardingStore } {
	const store = use(OnboardingContext);
	if (!store) throw new Error("useOnboarding must be used inside OnboardingProvider");
	const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
	return { snapshot, store };
}
