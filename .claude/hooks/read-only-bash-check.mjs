// The check of the read-only-bash hook (read-only-bash.mjs). It allows a Bash
// command only when each part of a pipe reads: some git, gh and npm read
// commands, and text tools. Each command has its own argument rules (an
// allowlist where the tool can write or start a program). Anything this file
// does not know is blocked.

/** Text that can write, chain or start another command. Quotes do not protect: a quoted ">" is refused too. */
const UNSAFE = /[;&`\\]|\$\(|>|<|\|\|/;

/** True when a long option (`--name` or `--name=value`) is `name` or a shortened form of it (git and sort accept those). */
const longIs = (token, names) => {
	if (!token.startsWith("--")) return false;
	const name = token.slice(2).split("=")[0];
	return name.length > 0 && names.some((n) => n.startsWith(name));
};
/** True when a short option cluster (`-abc`) has one of the letters. */
const shortHas = (token, letters) => /^-[^-]/.test(token) && [...token.slice(1).split("=")[0]].some((c) => letters.includes(c));
const positional = (args) => args.filter((a) => !a.startsWith("-"));

const GIT_READ = new Set(["diff", "log", "show", "status", "blame", "ls-files", "ls-tree", "rev-parse", "merge-base", "grep", "cat-file"]);
/** git options that write a file or start a program. */
const GIT_UNSAFE_LONG = ["output", "ext-diff", "open-files-in-pager", "textconv", "exec", "upload-pack", "receive-pack", "config-env"];
const BRANCH_FLAGS = new Set(["--list", "-a", "-r", "-v", "-vv", "--all", "--remotes"]);

function git(args) {
	// No options before the subcommand: -C, --git-dir, --work-tree and -c can
	// point git at a fake repository in the PR, whose config runs a program
	// (core.fsmonitor, diff.external, core.pager). The agent works from the root.
	const [sub, ...opts] = args;
	if (sub?.startsWith("-")) return "git: no options before the subcommand (-C, -c, --git-dir); run git from the repository root";
	if (sub === "remote") return opts.length === 1 && opts[0] === "-v" ? null : "git remote: only `git remote -v`";
	if (sub === "branch") {
		// A branch name without --list creates a branch; -d, -m, -c and the like change one.
		if (opts.some((o) => o.startsWith("-") && !BRANCH_FLAGS.has(o))) return "git branch: only --list, -a, -r, -v";
		if (positional(opts).length && !opts.includes("--list")) return "git branch: a pattern needs --list";
		return null;
	}
	if (!GIT_READ.has(sub)) return `git ${sub ?? ""}: not a read command`;
	for (const o of opts) {
		if (longIs(o, GIT_UNSAFE_LONG)) return `git: ${o} can write a file or start a program`;
		if (sub === "grep" && shortHas(o, "O")) return "git grep: -O starts a program";
	}
	return null;
}

const GH_READ = { pr: ["view", "diff", "list", "checks"], issue: ["view", "list"], run: ["view", "list"] };
function gh([group, sub]) {
	return GH_READ[group]?.includes(sub) ? null : `gh ${group ?? ""} ${sub ?? ""}: not a read command`;
}

/** npm audit only with these options; `npm audit fix` writes. */
const NPM_AUDIT_OPTION = /^(?:--omit=\S+|--include=\S+|--json|--audit-level=\S+|--workspace=\S+|-w|--workspaces|--include-workspace-root|--production)$/;
/** Options for npm ls, explain and view. Others (for example --prefix, --userconfig) can load another config. */
const NPM_READ_OPTION = /^(?:--json|--all|-a|--long|-l|--parseable|-p|--depth=\d+|--omit=\S+|--workspace=\S+|-w|--workspaces|--production)$/;
function npm([sub, ...opts]) {
	if (sub === "audit") return opts.every((o) => NPM_AUDIT_OPTION.test(o)) ? null : "npm audit: only report options (no fix, no signatures)";
	if (sub === "ls" || sub === "explain" || sub === "view") {
		const bad = opts.find((o) => o.startsWith("-") && !NPM_READ_OPTION.test(o));
		return bad ? `npm ${sub}: option ${bad} is not on the list` : null;
	}
	return `npm ${sub ?? ""}: not a read command`;
}

/** sed only as `sed -n '<lines>p' <files>`: no w, W, e, r or R commands and no other options. */
const SED_PRINT = /^(?:\d+|\$)?(?:,(?:\d+|\$))?p$/;
function sed(args) {
	const [flag, script, ...files] = args;
	if (flag !== "-n" || !SED_PRINT.test(script ?? "")) return "sed: only `sed -n '<from>,<to>p' <file>`";
	return files.some((f) => f.startsWith("-")) ? "sed: no options after the script" : null;
}

function sort(args) {
	for (const a of args) {
		if (longIs(a, ["output", "compress-program"]) || shortHas(a, "o")) return "sort: -o and --compress-program write or start a program";
	}
	return null;
}

const FIND_UNSAFE = /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/;
function find(args) {
	return args.some((a) => FIND_UNSAFE.test(a)) ? "find: -exec, -delete and -fprint are not read-only" : null;
}

function rg(args) {
	return args.some((a) => longIs(a, ["pre", "hostname-bin", "search-zip"]) || shortHas(a, "z"))
		? "rg: --pre, --hostname-bin and -z start a program"
		: null;
}

/** `uniq in out` writes `out` ("-" and "--" count as file names too), so uniq reads only from a pipe, with these options. */
const uniq = (args) => (args.every((a) => /^-[cdui]+$/.test(a)) ? null : "uniq: only -c, -d, -u and -i, input from a pipe");

/** Tools that only read, whatever their arguments. */
const PLAIN = new Set(["cat", "head", "tail", "wc", "ls", "grep", "cut", "tr", "nl", "stat", "jq", "diff", "realpath", "dirname", "basename", "pwd", "echo", "printf", "true"]);
const RULES = { git, gh, npm, sed, sort, find, rg, uniq };

const PIPE = Symbol("pipe");
/** The only characters of an unquoted word: none of them means anything to bash or zsh. A word must not start with "=" (zsh). */
const PLAIN_WORD = /^[A-Za-z0-9_\-.,/:=@%+]+$/;
/** Characters that bash or zsh still read inside double quotes. */
const DOUBLE_QUOTE_ACTIVE = /[$`\\!]/;
const SPACE = /[ \t]/;

/**
 * Splits the command into words and pipes, as the shell does, or returns
 * null when the shell could read it differently. It uses allowlists, not
 * denylists: the command must be printable ASCII; words split only on
 * spaces and tabs; an unquoted word has only PLAIN_WORD characters; a
 * quote wraps a whole word ('a b' or "a b", never a'b' or 'a'b); a
 * double-quoted word has nothing that the shell expands. Single-quoted
 * words are literal. So the words that this file checks are exactly the
 * words that the shell runs.
 */
export function tokens(text) {
	if (/[^\x20-\x7e\t]/.test(text)) return null;
	const out = [];
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (SPACE.test(c)) { i++; continue; }
		if (c === "|") { out.push(PIPE); i++; continue; }
		let word;
		if (c === "'" || c === '"') {
			const end = text.indexOf(c, i + 1);
			if (end < 0) return null;
			word = text.slice(i + 1, end);
			if (c === '"' && DOUBLE_QUOTE_ACTIVE.test(word)) return null;
			i = end + 1;
		} else {
			let end = i;
			while (end < text.length && !SPACE.test(text[end]) && text[end] !== "|") end++;
			word = text.slice(i, end);
			if (!PLAIN_WORD.test(word) || word.startsWith("=")) return null;
			i = end;
		}
		if (i < text.length && !SPACE.test(text[i]) && text[i] !== "|") return null; // a quote touches other text
		out.push(word);
	}
	return out;
}

/** Returns null when the command only reads, else the reason to block it. */
export function check(command) {
	const text = String(command ?? "").trim();
	if (!text) return "empty command";
	if (/\n/.test(text)) return "one command per call";
	if (UNSAFE.test(text)) return "no redirects, chains, background jobs, escapes or command substitution";
	const all = tokens(text);
	if (!all) return "use plain ASCII words (letters, digits, _ - . , / : = @ % +), and put other characters in single quotes around the whole word";
	const parts = [[]];
	for (const t of all) t === PIPE ? parts.push([]) : parts.at(-1).push(t);
	for (const [cmd, ...args] of parts) {
		if (!cmd) return "empty pipe part";
		const rule = RULES[cmd];
		const reason = rule ? rule(args) : PLAIN.has(cmd) ? null : `not a read-only command: ${cmd}`;
		if (reason) return reason;
	}
	return null;
}
