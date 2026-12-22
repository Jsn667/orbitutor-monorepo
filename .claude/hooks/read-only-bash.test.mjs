// Run: node --test .claude/hooks/
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { check } from "./read-only-bash.mjs";

const HOOK = fileURLToPath(new URL("./read-only-bash.mjs", import.meta.url));

const allowed = [
	"git diff origin/main...HEAD",
	"git -C apps/web log --oneline -20",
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

	it("blocks when the hook input is not JSON", () => {
		assert.throws(() => execFileSync(process.execPath, [HOOK], { input: "not json", stdio: ["pipe", "pipe", "pipe"] }), (error) => error.status === 2);
	});
});
