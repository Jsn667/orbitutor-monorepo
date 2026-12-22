// Run: node --test .claude/hooks/
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { check } from "./read-only-bash-check.mjs";

const HOOK = fileURLToPath(new URL("./read-only-bash.mjs", import.meta.url));

const allowed = [
	"git diff origin/main...HEAD",
	"git log --oneline -20 -- apps/web",
	"git show HEAD:apps/web/server/crypto.ts",
	"git diff --stat main...HEAD | head -50",
	"gh pr diff 12",
	"gh pr view 12 --json body",
	"npm audit --omit=dev",
	"grep -rn withUser apps/web/app | wc -l",
	"rg -n 'process.env' packages/server/src",
	"sed -n 1,80p apps/desktop/electron/phone-access.cjs",
	"find apps/web/db/migrations -name '*.sql'",
	"cat package.json | jq .dependencies",
	"npm audit --omit=dev --json",
	"sed -n '10,40p' apps/web/server/crypto.ts",
	"sed -n 5p file",
	"git branch --list 'feat/*'",
	"git branch -a",
	"git remote -v",
	"sort -u list.txt",
	"find apps -name '*.ts' -path \"*/server/*\"",
	"grep -rn 'a|b' packages/server/src",
	"git log '--format=%h %s' -5",
	"cat package.json | uniq -c",
	"npm ls --json --depth=0",
	"npm view left-pad version",
	"npm explain undici --json",
];

const blocked = [
	"rm -rf apps",
	"git push origin HEAD",
	"git commit -m x",
	"git checkout main",
	"git diff --output=/tmp/x main",
	"git -c core.pager=sh diff",
	"git diff main > /tmp/x",
	"cat a >> b",
	"echo hi; rm x",
	"ls && rm x",
	"ls || rm x",
	"sleep 9 &",
	"echo $(rm x)",
	"echo `rm x`",
	"sed -i s/a/b/ file",
	"sed -n 'w out' file",
	"find . -delete",
	"find . -exec rm {} ;",
	"sort -o out in",
	"rg --pre ./x foo",
	"curl https://example.com",
	"node -e 1",
	"npm install left-pad",
	"npx tsx script.ts",
	"gh pr comment 12 --body x",
	"gh pr merge 12",
	"gh api -X POST repos/x/y/issues",
	"grep x file | sh",
	"ls\nrm x",
	"",
	// Bypasses found by the plugin's commit review (2026-12-21).
	"npm audit fix",
	"npm audit fix --force",
	"npm audit signatures",
	"git diff --outp=/tmp/x main",
	"git log --out=/tmp/x",
	"git diff --ext main",
	"git grep -O foo",
	"git grep --open foo",
	"sort -uo out in",
	"sort --outp=out in",
	"sort --compress-program=sh in",
	"sed -n '1w out' file",
	"sed -n '1,5W out' file",
	"sed -n 'e rm x' file",
	"sed -n '1r /etc/passwd' file",
	"sed -n --in-place=bak 1p file",
	"git branch -a -D main",
	"git branch --list -d main",
	"git branch -r -m a b",
	"git remote -v add evil https://example.com",
	// Second review (2026-12-21): word splitting, expansion, uniq, npm options.
	"git 'diff'x --output=y",
	"git di'ff --outp'ut=/tmp/x",
	"git diff \"--output\"=x",
	"find . *",
	"find . -name x -o $DEL",
	"git diff ~/x",
	"ls {a,b}",
	"cat ?",
	"cat [ab]",
	"echo \"$HOME\"",
	"uniq - out",
	"uniq -- in out",
	"uniq in",
	"uniq -f 1 in",
	"npm ls --prefix=/tmp/x",
	"npm view left-pad --userconfig=/tmp/x",
	"npm explain --foo",
	"sort '-'o out in",
	// Third review: an allowlist of characters, not a denylist.
	"cat (x)",
	"cat x#y",
	"ls =rm",
	"cat !x",
	"echo \"a!b\"",
	"git diff\u00a0--output=x",
	"cat x\u2003y",
	"cat ^x",
	"ls \u00e9",
	"cat 'a\u0007b'",
	// Fourth review: -C can point git at a fake repository in the PR, whose config runs a program.
	"git -C apps/web log --oneline -20",
	"git -C fixtures/evil status",
	"git --git-dir=fixtures/evil diff",
	"git --work-tree=x status",
	"git -c core.fsmonitor=x status",
];

describe("read-only-bash", () => {
	for (const command of allowed) it(`allows: ${command}`, () => assert.equal(check(command), null));
	for (const command of blocked) it(`blocks: ${JSON.stringify(command)}`, () => assert.notEqual(check(command), null));

	it("exits 2 with a reason for a blocked command, and 0 for an allowed one", () => {
		const run = (command) => {
			try {
				execFileSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }), stdio: ["pipe", "pipe", "pipe"] });
				return { code: 0, stderr: "" };
			} catch (error) {
				return { code: error.status, stderr: String(error.stderr) };
			}
		};
		assert.equal(run("git status").code, 0);
		const out = run("git push");
		assert.equal(out.code, 2);
		assert.match(out.stderr, /read-only agent/);
	});

	it("still checks when it runs through a symlinked path", () => {
		const dir = mkdtempSync(join(tmpdir(), "ro-hook-"));
		const link = join(dir, "hook.mjs");
		symlinkSync(HOOK, link);
		try {
			assert.throws(
				() => execFileSync(process.execPath, [link], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "rm -rf x" } }), stdio: ["pipe", "pipe", "pipe"] }),
				(error) => error.status === 2,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("blocks when the hook input is not JSON", () => {
		assert.throws(() => execFileSync(process.execPath, [HOOK], { input: "not json", stdio: ["pipe", "pipe", "pipe"] }), (error) => error.status === 2);
	});
});
