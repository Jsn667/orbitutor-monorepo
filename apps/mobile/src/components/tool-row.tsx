/** A folded tool call in the transcript, as the desktop's tool-call card. */
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { ToolRowData } from "@/lib/tool-row";

import { SPACE } from "./spacing";
import { FONT, LABEL, TYPE, usePalette } from "./ui";

export function ToolRow({ row }: { row: ToolRowData }) {
	const c = usePalette();
	const [open, setOpen] = useState(false);
	return (
		<Pressable
			onPress={() => setOpen((o) => !o)}
			accessibilityRole="button"
			accessibilityState={{ expanded: open }}
			accessibilityLabel={`${row.failed ? "Failed tool" : "Tool"} ${row.name}${row.arg ? `, ${row.arg}` : ""}`}
			testID={`tool-${row.id}`}
		>
			<View style={styles.toolHead}>
				<Text style={[LABEL, { color: row.failed ? c.danger : c.muted }]}>
					{row.name.toUpperCase()}
				</Text>
				{row.arg ? (
					<Text style={[styles.toolArg, { color: c.muted }]} numberOfLines={1}>
						{row.arg}
					</Text>
				) : null}
				<Text style={[styles.toolArg, { color: c.muted }]}>{open ? "▾" : "▸"}</Text>
			</View>
			{open ? (
				<View
					style={[styles.toolPanel, { borderColor: c.line, backgroundColor: c.panel }]}
					testID={`tool-panel-${row.id}`}
				>
					{row.input ? <ToolBlock title="INPUT" text={row.input} /> : null}
					{row.failed ? (
						<ToolBlock title="ERROR" text="The tool failed." color={c.danger} />
					) : row.output ? (
						<ToolBlock title="OUTPUT" text={row.output} />
					) : null}
					{!row.input && !row.failed && !row.output ? (
						<Text style={[styles.toolText, { color: c.muted }]}>No input or output.</Text>
					) : null}
				</View>
			) : null}
		</Pressable>
	);
}

function ToolBlock({ title, text, color }: { title: string; text: string; color?: string }) {
	const c = usePalette();
	return (
		<View style={styles.toolBlock}>
			<Text style={[LABEL, { color: c.muted }]}>{title}</Text>
			<Text style={[styles.toolText, { color: color ?? c.text }]}>{text}</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	toolHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	toolArg: { ...TYPE.xs, fontFamily: FONT.ui, flexShrink: 1 },
	toolPanel: {
		marginTop: SPACE.sm,
		borderWidth: 1,
		borderRadius: 16,
		padding: SPACE.md,
		gap: SPACE.sm,
	},
	toolBlock: { gap: SPACE.xs },
	toolText: { fontFamily: FONT.ui, fontSize: 11, lineHeight: 18 },
});
