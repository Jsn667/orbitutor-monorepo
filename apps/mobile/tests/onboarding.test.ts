/** The phone's onboarding record (slice L8, D-029). */
import {
	ONBOARDING_SAVE_FAILED,
	PHONE_ONBOARDING_PAGES,
	createOnboardingStore,
	phoneOnboardingDue,
	type OnboardingStorage,
} from "@/lib/onboarding";

function memory(initial: string | null = null) {
	let value = initial;
	const storage: OnboardingStorage & {
		value: () => string | null;
		fail: boolean;
		readFails: boolean;
	} = {
		fail: false,
		readFails: false,
		value: () => value,
		async read() {
			if (storage.readFails) throw new Error("keychain: -25308");
			return value;
		},
		async write(next) {
			if (storage.fail) throw new Error("keychain: -34018");
			value = next;
		},
	};
	return storage;
}

beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

it("has the phone's pages in the order of the plan", () => {
	expect(PHONE_ONBOARDING_PAGES).toEqual(["welcome", "phone", "dictation", "lesson"]);
});

it("reads an empty record before anything is saved", async () => {
	const store = createOnboardingStore(memory());
	expect(store.getSnapshot().loaded).toBe(false);
	await store.load();
	expect(store.getSnapshot()).toEqual({ loaded: true, failed: false, section: { pages: {} } });
});

it("saves a status first, then shows it", async () => {
	const storage = memory();
	const store = createOnboardingStore(storage);
	await store.load();
	expect(await store.setPage("welcome", "done")).toBe(true);
	expect(await store.setPage("phone", "skipped")).toBe(true);
	expect(JSON.parse(storage.value()!)).toEqual({
		v: 1,
		pages: { welcome: "done", phone: "skipped" },
	});
	expect(store.getSnapshot().section.pages).toEqual({ welcome: "done", phone: "skipped" });
});

it("keeps the old status when the save fails, and gives a message", async () => {
	const storage = memory();
	const store = createOnboardingStore(storage);
	await store.load();
	storage.fail = true;
	expect(await store.setPage("welcome", "done")).toBe(false);
	expect(store.getSnapshot().section.pages).toEqual({});
	expect(ONBOARDING_SAVE_FAILED).toBe("The phone could not save this step. Try again.");
});

it("keeps only known pages and statuses from a damaged record", async () => {
	const store = createOnboardingStore(
		memory(JSON.stringify({ v: 1, pages: { welcome: "done", phone: "maybe", nope: "done" } })),
	);
	await store.load();
	expect(store.getSnapshot().section.pages).toEqual({ welcome: "done" });
});

it("reads a record that is not JSON, or of another version, as empty", async () => {
	for (const raw of ["{not json", JSON.stringify({ v: 2, pages: { welcome: "done" } })]) {
		const store = createOnboardingStore(memory(raw));
		await store.load();
		expect(store.getSnapshot()).toEqual({ loaded: true, failed: false, section: { pages: {} } });
	}
});

it("marks a failed read, so the wizard does not show by itself", async () => {
	const storage = memory();
	storage.readFails = true;
	const store = createOnboardingStore(storage);
	await store.load();
	const snapshot = store.getSnapshot();
	expect(snapshot).toMatchObject({ loaded: true, failed: true });
	expect(phoneOnboardingDue(snapshot, { setUp: false })).toBe(false);
});

it("tells listeners about each change", async () => {
	const store = createOnboardingStore(memory());
	const seen = jest.fn();
	const stop = store.subscribe(seen);
	await store.load();
	await store.setPage("welcome", "done");
	stop();
	await store.setPage("phone", "done");
	expect(seen).toHaveBeenCalledTimes(2);
});

describe("phoneOnboardingDue", () => {
	const loaded = (pages: Record<string, string>) => ({
		loaded: true,
		failed: false,
		section: { pages: pages as never },
	});

	it("is false while the record loads", () => {
		expect(
			phoneOnboardingDue(
				{ loaded: false, failed: false, section: { pages: {} } },
				{ setUp: false },
			),
		).toBe(false);
	});

	it("is true at the first start: nothing saved and the phone is not set up", () => {
		expect(phoneOnboardingDue(loaded({}), { setUp: false })).toBe(true);
	});

	it("is false for a phone that was paired, or chose where lessons run, before the wizard", () => {
		expect(phoneOnboardingDue(loaded({}), { setUp: true })).toBe(false);
	});

	it("stays true after the pairing page, until each page has a status", () => {
		const some = loaded({ welcome: "done", phone: "done" });
		expect(phoneOnboardingDue(some, { setUp: true })).toBe(true);
		const all = loaded({ welcome: "done", phone: "skipped", dictation: "done", lesson: "done" });
		expect(phoneOnboardingDue(all, { setUp: false })).toBe(false);
	});
});

describe("edges of the record (tester)", () => {
	it("does not tell listeners about a save that failed", async () => {
		const storage = memory();
		const store = createOnboardingStore(storage);
		await store.load();
		const seen = jest.fn();
		store.subscribe(seen);
		storage.fail = true;
		await store.setPage("welcome", "done");
		expect(seen).not.toHaveBeenCalled();
	});

	it("keeps the other pages when a page gets a new status", async () => {
		const storage = memory(JSON.stringify({ v: 1, pages: { welcome: "done", phone: "done" } }));
		const store = createOnboardingStore(storage);
		await store.load();
		expect(await store.setPage("phone", "skipped")).toBe(true);
		expect(JSON.parse(storage.value()!)).toEqual({
			v: 1,
			pages: { welcome: "done", phone: "skipped" },
		});
	});

	it("after a failed read, saves a step (Run setup again) and still shows no wizard by itself", async () => {
		const storage = memory();
		storage.readFails = true;
		const store = createOnboardingStore(storage);
		await store.load();
		expect(await store.setPage("welcome", "done")).toBe(true);
		expect(JSON.parse(storage.value()!)).toEqual({ v: 1, pages: { welcome: "done" } });
		const snapshot = store.getSnapshot();
		expect(snapshot).toMatchObject({ loaded: true, failed: true });
		expect(snapshot.section.pages).toEqual({ welcome: "done" });
		expect(phoneOnboardingDue(snapshot, { setUp: false })).toBe(false);
	});

	it("reads a record with no version, or a JSON null, as empty", async () => {
		for (const raw of [JSON.stringify({ pages: { welcome: "done" } }), "null"]) {
			const store = createOnboardingStore(memory(raw));
			await store.load();
			expect(store.getSnapshot()).toEqual({ loaded: true, failed: false, section: { pages: {} } });
		}
	});

	it("is true for a started wizard on a phone that is not set up", () => {
		const snapshot = {
			loaded: true,
			failed: false,
			section: { pages: { welcome: "done" as const } },
		};
		expect(phoneOnboardingDue(snapshot, { setUp: false })).toBe(true);
	});
});

describe("review fixes", () => {
	it("reads the record again before a save after a failed read, so the old statuses stay", async () => {
		const storage = memory(
			JSON.stringify({
				v: 1,
				pages: { welcome: "done", phone: "done", dictation: "done", lesson: "skipped" },
			}),
		);
		storage.readFails = true;
		const store = createOnboardingStore(storage);
		await store.load();
		storage.readFails = false;
		expect(await store.setPage("welcome", "skipped")).toBe(true);
		expect(JSON.parse(storage.value()!).pages).toEqual({
			welcome: "skipped",
			phone: "done",
			dictation: "done",
			lesson: "skipped",
		});
		expect(store.getSnapshot().failed).toBe(false);
	});

	it("marks each page skipped for a phone that was set up before the wizard", async () => {
		const storage = memory();
		const store = createOnboardingStore(storage);
		await store.load();
		await store.skipAll();
		expect(JSON.parse(storage.value()!).pages).toEqual({
			welcome: "skipped",
			phone: "skipped",
			dictation: "skipped",
			lesson: "skipped",
		});
	});
});
