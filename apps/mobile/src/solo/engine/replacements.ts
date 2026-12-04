/**
 * Phone versions of the desktop-only engine files (scripts/solo-engine/build.cjs
 * puts this file in their place). The phone has no files, no sub-agents and
 * no debug recorder. The file tools must exist, because the engine's tool
 * lists name them; `PHONE_TOOLS_OFF` (entry.ts) removes them from each turn.
 */
declare const __PROMPTS__: Record<
	"prober" | "teacher" | "practice",
	{ path: string; text: string }[]
>;

const unavailable = (): never => {
	throw new Error("This tool is not available on the phone.");
};
const noTool = (name: string) => ({
	name,
	label: name,
	description: "",
	parameters: { type: "object", properties: {} },
	execute: async () => unavailable(),
});

// config.ts
export const PATHS = { root: "", data: "", debug: "" };

// agent/models.ts (the app always gives the engine its model)
export const APP_IDENTITY = Object.freeze({
	userAgent: Object.freeze({ custom: "orbitutor-phone" }),
	attribution: Object.freeze({ name: "orbitutor", url: "https://orbitutor.com" }),
});
export const appIdentity = () => APP_IDENTITY;
export const piEngineFor = unavailable;

// agent/provider-events.ts and agent/background-capture.ts
export const providerEventObserver = () => undefined;
export const capturePreparedBackgroundPayload = () => {};
export const createBackgroundCapture = () => undefined;
export const backgroundCaptureStream = <T>(streamFn: T) => streamFn;

// agent/prompt-segments.ts: the desktop's own segments, read at build time.
export function effectivePromptSegments(agent: "prober" | "teacher" | "practice") {
	return __PROMPTS__[agent].map(({ path, text }) => ({
		path,
		sourceText: text,
		overrideText: null,
		enabled: false,
		shared: false,
	}));
}

// agent/tools/{read,ls,find,grep,learner-image,pdf-figure,fs-shared}.ts
export const readTool = noTool("read");
export const createReadTool = () => readTool;
export const lsTool = noTool("ls");
export const findTool = noTool("find");
export const grepTool = noTool("grep");
export const loadLearnerImage = unavailable;
export const checkLearnerImage = unavailable;
export const checkPdfPage = unavailable;
export const resolveSourcePath = unavailable;

// pi-ai utils/provider-env.js: no environment on the phone, so no API key from one.
export const getProviderEnvValue = () => undefined;
