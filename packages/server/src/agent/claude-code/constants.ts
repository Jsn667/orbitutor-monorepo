export { CLAUDE_CODE_PROVIDER } from "@orbitutor/core/contracts/claude-code";

export const CLAUDE_CODE_API = "claude-code-cli";

export enum ClaudeCodeError {
	CliNotFound = "claude CLI not found",
	NotSignedIn = "not signed in",
}
