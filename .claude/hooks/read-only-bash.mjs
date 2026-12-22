#!/usr/bin/env node
// PreToolUse hook for read-only agents (security-auditor). It blocks every
// Bash command that read-only-bash-check.mjs does not allow. Exit 2 blocks the
// command and sends stderr to the agent. This file always checks: it has no
// "only when run directly" test that could fail open. The agent's prompt
// also says "read only": this hook enforces it.

import { readFileSync } from "node:fs";
import { check } from "./read-only-bash-check.mjs";

let input;
try {
	input = JSON.parse(readFileSync(0, "utf8"));
} catch {
	console.error("read-only-bash: the hook input is not JSON, so the command is blocked.");
	process.exit(2);
}
if (input.tool_name !== "Bash") process.exit(0);
const reason = check(input.tool_input?.command);
if (reason) {
	console.error(`Blocked (read-only agent): ${reason}. Use Read, Grep or Glob, or a read-only git, gh or npm audit command.`);
	process.exit(2);
}
process.exit(0);
