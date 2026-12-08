export { CLAUDE_CODE_API, CLAUDE_CODE_PROVIDER } from "@orbitutor/core/contracts/claude-code";

export enum ClaudeCodeError {
	CliNotFound = "claude CLI not found",
	NotSignedIn = "not signed in",
}
