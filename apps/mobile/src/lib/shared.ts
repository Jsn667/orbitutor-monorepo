/**
 * The shared OrbiTutor code that the phone uses, from the @orbitutor/core
 * workspace package (packages/core). Import shared code from here only, so
 * one file shows what the phone takes from the core.
 */
export {
	SessionModel,
	visibleQueuedSteers,
	type SessionRecordSnapshot,
	type SessionState,
	type SessionStatus,
	type SteerQueueItem,
} from "@orbitutor/core/session-core";
export {
	AUTH_PROVIDER_KEYS,
	DICTATION_LANGUAGES,
	CLAUDE_CODE_PROVIDER,
	MODELS_NOT_CONFIGURED_CODE,
	PROVIDER_KEY_MISSING_CODE,
	CONFIDENCE_STOPS,
	cliContextWindowOf,
	QUESTION_TOOLS,
	activeProblemOf,
	DEFAULT_CONFIDENCE_INDEX,
	answerForPresentation,
	buildAnswer,
	dismissedAnswer,
	endsInFailedTurn,
	derivePlanStatusesLh,
	derivedNodeStatus,
	embedLearnerImage,
	emptyDockSelection,
	malformedQuestionsOf,
	parseProbeDoneInput,
	pendingQuestionOf,
	phaseAt3Lh,
	phaseTimeline,
	teachStepIndex,
	questionNeedsReveal,
	projectView,
	questionDataForCall,
	repairMathForDisplay,
	transformMathDelimiters,
	toggleOption,
	toggleOther,
	toolQuestionKind,
	type AnswerRequest,
	type ChatInput,
	type ChatKind,
	type ChatListItem,
	type DockSelection,
	type LhMessage,
	type LhViewMessage,
	type Phase3,
	type PlanNode,
	type PlanTree,
	type QuestionDraft,
	type QuestionAnswerData,
	type QuestionData,
} from "@orbitutor/core";
// The network policy of a demo (D-018): one policy for all three apps.
export { DEMO_CDN_HOSTS, DEMO_CSP } from "@orbitutor/core/demo-sandbox";
// The desktop's display repair for an SVG figure (issue 19): it adds the
// SVG namespace and writes &nbsp; as a number. Pure, no imports.
export { svgImageSource } from "@orbitutor/core/svg-image-source";
// The plan graph layout (issue 05 slice 0): dagre placement and edge paths,
// with no DOM. Since upstream v0.7.0 the desktop has its own layout with a
// font measure; the fork keeps this copy for the phone (src/core/plan-layout-phone.ts).
export {
	ARROW_HEAD,
	GLOW_BLUR,
	GLOW_MARGIN,
	GLOW_REACH,
	GRAPH_PAD,
	HEAD_H,
	HEAD_W,
	LINE_H,
	NODE_H,
	NODE_W_MIN,
	STROKE_W,
	TEXT_CAP_SCALE,
	blockLayout,
	edgePathD,
	wrapTitle,
	type LayoutNode,
} from "@orbitutor/core/plan-layout-phone";
// The desktop folder order (issue 20): the Chains folders and their order.
// Import the files directly: the src/core barrel is not needed here.
export {
	folderTree,
	type FolderLevelItem,
	type FolderTree,
	type FolderTreeSource,
} from "@orbitutor/core/folder-order";
export type {
	OrganizationAction,
	SourceDirectory,
	SourceFolder,
	SourceOrganization,
} from "@orbitutor/core/source-organization";
// The desktop rule for "this folder is empty" (no subfolder, no placed source).
export { folderIsEmpty } from "@orbitutor/core/source-organization";
export type {
	Cluster,
	GraphChain,
	GraphEdge,
	GraphNode,
	GraphSnapshot,
	Position,
	ProvenancePoint,
} from "@orbitutor/core/contracts/graph";
// Session stats (issue 08 slice E): the desktop stats bar strings and the
// session usage folds. Import the files directly.
export {
	catalogLimits,
	contextLimitForModel,
	formatContextMeasurement,
	formatTokens,
	formatUsd,
	planCostLabel,
	prettyModel,
} from "@orbitutor/core/usage-format";
export {
	sessionCacheHitRate,
	sessionCost,
	subscriptionLabel,
	subscriptionLabels,
	type SessionPricing,
} from "@orbitutor/core/prices";
export type { ChatSettings, TurnUsage } from "@orbitutor/core/contracts/chat";
// The stats bar strings: the desktop stats bar uses the same function.
export {
	sessionStatsSummary,
	type SessionStatsInput,
	type SessionStatsSummary,
	type SessionStatsTurn,
} from "@orbitutor/core/session-stats";
// The Graph tab (issue 08): the desktop chain rows, the graph view helpers,
// the canvas math and the session links. Import the files directly: the
// src/core barrel brings node:crypto.
export {
	DEFAULT_CHAIN_SORT,
	UNLABELED_SOURCE,
	buildChainRows,
	isSourceOpen,
	nextChainSort,
	sourceDisplayName,
	type ChainRows,
	type ChainSort,
	type ChainSortCol,
	type ChainSourceGroup,
} from "@orbitutor/core/chain-rows";
export { formatChainLine, type ReasoningChain } from "@orbitutor/core/chains";
export {
	displayCostTotals,
	isNodeVisible,
	seedMissingNodePositions,
} from "@orbitutor/core/graph-view-model";
export {
	CLICK_SLOP,
	CLUSTER_LIGHTNESS,
	FIT_PADDING,
	GLOW_ALPHA,
	GLOW_SCALE,
	LABEL_GAP,
	LABEL_LINE_HEIGHT,
	LABELS_FADE_RATIO,
	PICKING_PAD,
	REGION_LABEL_LINE_HEIGHT,
	REGION_LABEL_MAX_LINES,
	REGION_LABEL_MAX_WIDTH,
	ZOOM_EXTENT,
	arrowGeometry,
	blurRegionPixels,
	clusterHue,
	edgeGlyphs,
	fitTransform,
	isImpNodeId,
	labelAlpha,
	labelWrapWidth,
	pickNearest,
	regionAnchors,
	regionSplat,
	wrapLabel,
	wrapRegionLabel,
	zoomRatioOf,
	type ArrowGeom,
	type ClusterLightness,
	type EdgeGlyphs,
	type RegionAnchor,
	type RegionSplat,
} from "@orbitutor/core/graph-canvas-geometry";
export { messageIdFromHash, propositionSessionHref } from "@orbitutor/core/session-navigation";
export type { GraphCostSummary, RecentRun, StageCost } from "@orbitutor/core/cost-summary";
// The graph pipeline cost labels (issue 08 slice F): the cost number, the
// cost sheet and the run pills, the same code as the desktop panel.
export {
	graphCostStageRows,
	graphUsageLabel,
	pipelineRunSeconds,
	recentRunCostLabel,
	runTimeAgo,
	stageCostLabel,
	stageTokensLabel,
	stageUnpricedCount,
} from "@orbitutor/core/graph-cost-format";
// The local store (issue 09): the storage ports, the record shapes and the
// folds that the desktop's fs adapters run on each write. Import the files
// directly.
export type {
	ChatStore,
	CreateJobInit,
	GraphStore,
	JobPatch,
	JobStore,
	SettingsStore,
} from "@orbitutor/core/ports";
export {
	CURRENT_CHAT_VERSION,
	type ChatRecord,
	type ChatSummary,
	type ExtractionRunUsage,
	type ImageSnapshot,
	type SideChatThread,
} from "@orbitutor/core/contracts/chat";
export {
	CURRENT_GRAPH_FORMAT_VERSION,
	type CoverageEntry,
	type NotesSource,
	type SessionCheckpoint,
} from "@orbitutor/core/contracts/graph";
export type { JobRecord } from "@orbitutor/core/contracts/jobs";
export { danglingQuestionOf, problemCountOf } from "@orbitutor/core/native-messages";
export {
	graphToolsEnabled,
	resolveConversationSpec,
	resolveSettings,
} from "@orbitutor/core/settings-resolution";
export {
	COMPACTION_THRESHOLD_FLOOR,
	DEFAULT_THINKING_ORDER,
	EXTRACTION_CHUNK_TOKENS_FLOOR,
	FACTORY_SETTINGS,
	isModelsRefusal,
	isProviderKeyRefusal,
	sanitizeUserSettings,
	type AppearanceSettings,
	type ModelSlotName,
	type UserSettings,
} from "@orbitutor/core/settings";
// Lessons on this phone (issue 12): the desktop's input rules and event bus.
export {
	ChatInputError,
	dismissAppends,
	inputAppends,
	parseChatInput,
	parseDismissInput,
	parseUserSteerInput,
	retryDrops,
	assertNativeSubmissionTarget,
	type DismissInput,
} from "@orbitutor/core/input-events";
export { emit, subscribe } from "@orbitutor/core/events";
export {
	buildAbortSteer,
	buildProbeHandoffSteer,
	buildSubagentSteer,
	setSteerUiInverted,
	steerDelivered,
} from "@orbitutor/core/contracts/jobs";
export {
	SEARCH_ENGINES,
	type SearchEngineId,
	type SearchProvider,
	type SearchStatus,
} from "@orbitutor/core/search";
export { titleFromPrompt } from "@orbitutor/core/contracts/graph";
export type { CallUsage } from "@orbitutor/core/contracts/chat";
export {
	asAgentMessages,
	endsInDismissal,
	endsInQuestionRecovery,
	hasProbeDone,
	hasUnresolvedQuestion,
	needsContinuation,
	newMessageId,
	newUserSteer,
} from "@orbitutor/core/native-messages";
// The desktop's themes (issue 12 E4).
export {
	BUILTIN_THEMES,
	DEFAULT_THEME_ID,
	resolveTheme,
	themeVars,
	type Theme,
} from "@orbitutor/core/themes";
export {
	firstOpenPage,
	onboardingDue,
	sanitizeOnboarding,
	withPageStatus,
	type OnboardingPageId,
	type OnboardingPageStatus,
	type OnboardingSettings,
} from "@orbitutor/core/onboarding";
// Slice L1 (practice): the strength ring of each complete plan step.
export {
	parsePracticeStepsResponse,
	ringText,
	sessionsText,
	type PracticeStepView,
} from "@orbitutor/core/practice-steps";
// Slice L3 (practice): the due list of all lessons.
export {
	dueStepText,
	dueToday,
	lessonOf,
	parsePracticeDueResponse,
	type DueStepView,
} from "@orbitutor/core/practice-due";
export type { StrengthLevel } from "@orbitutor/core/practice-ledger";
// Slice L2 (practice): practice from plan steps.
export {
	nextProblemReady,
	parsePracticeSource,
	practicePrompt,
	topicPracticeSteps,
	type PracticeSource,
} from "@orbitutor/core/practice-source";
// Slice L4: "Show in chat" on the step card.
export {
	SHOW_IN_CHAT,
	STEP_LESSON_DELETED,
	STEP_NEAREST_MESSAGE,
	STEP_NOT_IN_CHAT,
	STEP_SCROLL_FAILED,
	messageAnchorParts,
	stepChatTarget,
	type StepChatTarget,
} from "@orbitutor/core/step-chat-target";
// Slice L5: the welcome back card.
export {
	WARM_UP_MAX_PROBLEMS,
	lastChatTarget,
	welcomeBack,
	type WelcomeBack,
} from "@orbitutor/core/welcome-back";
// The texts for an error of a model's provider. They are written for the learner.
export { savedProviderError } from "@orbitutor/core/provider-error-text";
