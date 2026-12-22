#!/usr/bin/env node
// PreToolUse hook for read-only agents (security-auditor). It allows a Bash
// command only when each part of it reads: git and gh read commands, npm
// audit, and text tools. It blocks writes, redirects, command chains,
// substitution and network tools. Exit 2 blocks the command; stderr goes to
// the agent. The agent's prompt also says "read only": this hook enforces it.

import { readFileSync } from "node:fs";

const GIT = /^git (?:-C \S+ )?(?:diff|log|show|status|blame|ls-files|ls-tree|rev-parse|merge-base|grep|cat-file|branch --list|branch -a|branch -r|remote -v)(?:\s|$)/;
const GH = /^gh (?:pr (?:view|diff|list|checks)|issue (?:view|list)|run (?:view|list))(?:\s|$)/;
const NPM = /^npm (?:audit|ls|explain|view)(?:\s|$)/;
const TEXT = /^(?:cat|head|tail|wc|ls|grep|rg|sort|uniq|cut|tr|nl|file|stat|jq|diff|realpath|dirname|basename|pwd|echo|printf|true)(?:\s|$)/;
const SED = /^sed -n(?:\s|$)/;
const FIND = /^find\s/;

/** Text that can write, chain or start another command. Quotes do not protect: a quoted ">" is refused too. */
const UNSAFE = /[;&`]|\$\(|>|<\(|\|\|/;
const FIND_UNSAFE = /\s-(?:exec|execdir|ok|okdir|delete|fprint\S*|fls)\b/;
const SED_UNSAFE = /(?:^|\s)-i|\bw\s|\/w\s|\be\b/;
/** Options that write a file or start a program (git diff --output, sort -o, rg --pre). */
const OPTION_UNSAFE = /\s--output\b|\s--pre\b|\s--ext-diff\b|\s--open-files-in-pager\b|^sort\b.*\s-o/;

/** Returns null when the command only reads, else the reason to block it. */
export function check(command) {
	const text = String(command ?? "").trim();
	if (!text) return "empty command";
	if (/\n/.test(text)) return "one command per call";
	if (UNSAFE.test(text)) return "no redirects, chains, background jobs or command substitution";
	for (const raw of text.split("|")) {
		const part = raw.trim();
		if (OPTION_UNSAFE.test(part)) return `an option that writes a file or starts a program: ${part}`;
		if (GIT.test(part) || GH.test(part) || NPM.test(part) || TEXT.test(part)) continue;
		if (SED.test(part) && !SED_UNSAFE.test(part.slice(6))) continue;
		if (FIND.test(part) && !FIND_UNSAFE.test(part)) continue;
		return `not a read-only command: ${part.split(/\s/)[0]}`;
	}
	return null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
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
}
