import type { AuditVerdicts } from "@orbitutor/core/contracts";
import type { GraphStore } from "@orbitutor/core/ports";

/**
 * The links of an audit to ideas that show now. The learner can delete a lesson
 * during the audit, and a link to its hidden idea would show that idea again.
 * Without the link, the merge makes a new idea.
 */
export function withShownLinks({ links }: AuditVerdicts, shown: Pick<GraphStore, "readNodes">): AuditVerdicts {
	const ids = new Set(shown.readNodes().map((node) => node.id));
	return { links: links.filter((link) => ids.has(link.linkTo)) };
}
