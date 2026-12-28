/**
 * Which arguments the app shows (ADR 0005, section 6). The rules are the ones of
 * `simplifyChains`: an argument is redundant when a shorter one has the same
 * conclusion and covers its premises. But this list can come from a hostile
 * device. Thus the calculation has no recursion, and it counts its steps.
 */
import type { GraphChain } from "../contracts/graph.ts";
import { chainKey } from "../graph.ts";
import { SYNC_LIMITS } from "./limits.ts";

interface Candidate {
	key: string;
	premises: readonly string[];
	createdAt: string;
}
const order = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);

/** Hides redundant arguments. With more than `steps` steps, it shows all arguments. Each conclusion keeps one or more. */
export function shownArguments<C extends GraphChain>(lines: C[], steps: number = SYNC_LIMITS.viewSteps): C[] {
	let left = steps;
	const keys = new Map(lines.map((line) => [line, chainKey(line.premises, line.conclusion)]));
	const byConclusion = new Map<string, Map<string, Candidate>>();
	for (const line of lines) {
		const key = keys.get(line)!;
		const list = byConclusion.get(line.conclusion) ?? new Map<string, Candidate>();
		// The first line of an argument gives its time.
		if (!list.has(key)) list.set(key, { key, premises: line.premises, createdAt: line.createdAt });
		byConclusion.set(line.conclusion, list);
	}
	/** The premises and each idea behind them. */
	const behind = ({ premises }: Candidate): ReadonlySet<string> => {
		const out = new Set(premises);
		// A set gives also the items that arrive during the loop.
		for (const idea of out)
			for (const argument of byConclusion.get(idea)?.values() ?? []) {
				left -= 1 + argument.premises.length;
				if (left < 0) return out;
				for (const premise of argument.premises) out.add(premise);
			}
		return out;
	};
	const hidden = new Set<string>();
	for (const candidates of byConclusion.values()) {
		if (candidates.size < 2) continue;
		const kept: { argument: Candidate; covers?: ReadonlySet<string> }[] = [];
		for (const candidate of [...candidates.values()].sort((a, b) => a.premises.length - b.premises.length || order(a.createdAt, b.createdAt) || order(a.key, b.key))) {
			const own = new Set(candidate.premises);
			const isRedundant = kept.some((other) => {
				left -= 1 + candidate.premises.length;
				if (left < 0) return false;
				if (other.argument.premises.every((premise) => own.has(premise))) return true;
				const covers = (other.covers ??= behind(other.argument));
				return candidate.premises.every((premise) => covers.has(premise));
			});
			if (isRedundant) hidden.add(candidate.key);
			else kept.push({ argument: candidate });
			if (left < 0) return lines;
		}
	}
	return hidden.size === 0 ? lines : lines.filter((line) => !hidden.has(keys.get(line)!));
}
