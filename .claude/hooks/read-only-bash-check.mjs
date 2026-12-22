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
	let rest = args;
	if (rest[0] === "-C") rest = rest.slice(2);
	const [sub, ...opts] = rest;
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
function npm([sub, ...opts]) {
	if (sub === "audit") return opts.every((o) => NPM_AUDIT_OPTION.test(o)) ? null : "npm audit: only report options (no fix, no signatures)";
	if (sub === "ls" || sub === "explain" || sub === "view") return null;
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

/** `uniq in out` writes `out`. */
const uniq = (args) => (positional(args).length > 1 ? "uniq: only one input file" : null);

/** Tools that only read, whatever their arguments. */
const PLAIN = new Set(["cat", "head", "tail", "wc", "ls", "grep", "cut", "tr", "nl", "stat", "jq", "diff", "realpath", "dirname", "basename", "pwd", "echo", "printf", "true"]);
const RULES = { git, gh, npm, sed, sort, find, rg, uniq };

/** Splits one pipe part into words and removes the quotes around each word. */
function words(part) {
	const out = [];
	const re = /'([^']*)'|"([^"]*)"|(\S+)/g;
	let m;
	while ((m = re.exec(part))) out.push(m[1] ?? m[2] ?? m[3]);
	return out;
}

/** Returns null when the command only reads, else the reason to block it. */
export function check(command) {
	const text = String(command ?? "").trim();
	if (!text) return "empty command";
	if (/\n/.test(text)) return "one command per call";
	if (UNSAFE.test(text)) return "no redirects, chains, background jobs, escapes or command substitution";
	for (const raw of text.split("|")) {
		const [cmd, ...args] = words(raw.trim());
		if (!cmd) return "empty pipe part";
		const rule = RULES[cmd];
		const reason = rule ? rule(args) : PLAIN.has(cmd) ? null : `not a read-only command: ${cmd}`;
		if (reason) return reason;
	}
	return null;
}
