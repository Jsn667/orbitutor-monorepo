/**
 * `packages/core/package.json` says `"sideEffects": false`, so a bundler removes
 * each core module that nothing uses. A module that does work when it loads would
 * disappear from an app with no error. Thus each core module only declares.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const CORE = fileURLToPath(new URL("../../core/src/", import.meta.url));

const isAssignment = (node: ts.Node): boolean =>
	(ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
	ts.isDeleteExpression(node) ||
	((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator));

/** True when the start value of a constant changes something else. The body of a function does not run at the load. */
function changesState(node: ts.Node): boolean {
	if (ts.isFunctionLike(node)) return false;
	return isAssignment(node) || (ts.forEachChild(node, changesState) ?? false);
}

function hasEffect(statement: ts.Statement): boolean {
	if (ts.isImportDeclaration(statement)) return statement.importClause === undefined; // import "./x.ts"
	if (ts.isVariableStatement(statement)) return changesState(statement);
	if (ts.isClassDeclaration(statement)) return statement.members.some((member) => ts.isClassStaticBlockDeclaration(member) || changesState(member));
	return !(
		ts.isExportDeclaration(statement) ||
		ts.isExportAssignment(statement) ||
		ts.isFunctionDeclaration(statement) ||
		ts.isInterfaceDeclaration(statement) ||
		ts.isTypeAliasDeclaration(statement) ||
		ts.isEnumDeclaration(statement) ||
		ts.isModuleDeclaration(statement) ||
		ts.isEmptyStatement(statement)
	);
}

function effectsOf(name: string, text: string): string[] {
	const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
	return file.statements.filter(hasEffect).map((statement) => `${name}:${file.getLineAndCharacterOfPosition(statement.getStart()).line + 1}: ${statement.getText().split("\n")[0]}`);
}

describe("packages/core has no effect at its load", () => {
	it("no module does work outside its declarations", () => {
		const files = fs.readdirSync(CORE, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name));
		assert.ok(files.length > 100);
		assert.deepEqual(files.flatMap((name) => effectsOf(name, fs.readFileSync(path.join(CORE, name), "utf8"))), [], 'move the work into a function, or remove "sideEffects": false');
	});
	for (const code of ['import "./x.ts";', "start();", "globalThis.x = 1;", "if (a) b();", "for (const a of b) c(a);", "const a = (globalThis.b ??= {});", "let n = 0, m = n++;", "class A { static { start(); } }", "class A { static a = (b = 1); }"]) {
		it(`finds ${code}`, () => assert.equal(effectsOf("x.ts", code).length, 1));
	}
	it("permits declarations", () => {
		const code = 'import { a } from "./a.ts"; export * from "./b.ts"; const m = new Map([[1, 2]]); export const f = () => { m.clear(); a.b = 1; }; export function g() { start(); } export default f; class A { static a = 1; b() { this.c = 1; } } type T = 1;';
		assert.deepEqual(effectsOf("x.ts", code), []);
	});
});
