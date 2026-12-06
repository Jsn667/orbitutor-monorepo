/**
 * Issue 05 slice A, on the desktop's recorded sessions: the teacher's
 * Markdown (apps/mobile) draws every golden teacher text as native views.
 */
import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react-native";

import { Markdown } from "@/components/markdown";
import * as highlight from "@/lib/code-highlight";
import { resetWebviews } from "../../../apps/mobile/tests/helpers/fake-webview";

const BASE = { fontSize: 16, lineHeight: 23, color: "#111" };
const show = (text: string) => render(<Markdown text={text} style={BASE} testID="md" />);

afterEach(() => {
	resetWebviews();
	jest.restoreAllMocks();
	highlight.resetCodeHighlighter();
});

describe("golden fixtures", () => {
	// The fork's recorded sessions: every teacher text must draw as Markdown,
	// never fall back to plain text.
	const dir = path.resolve(__dirname, "../../../apps/desktop/tests/fixtures/golden-data/chats");
	const texts: string[] = [];
	for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
		const record = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as {
			messages?: { role?: string; content?: unknown }[];
		};
		for (const m of record.messages ?? []) {
			if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
			for (const part of m.content as { type?: string; text?: unknown }[]) {
				if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
			}
		}
	}

	it("finds teacher text in the fixtures", () => {
		expect(texts.length).toBeGreaterThan(0);
	});

	it("draws every teacher text with no fallback", async () => {
		// The math islands keep their spinners (the WebView mock sends no
		// height). With real timers, the 80 ms spinner updates can keep the
		// `act` of `render` busy on a loaded CPU, so the test never ends.
		jest.useFakeTimers();
		try {
			const error = jest.spyOn(console, "error");
			for (const text of texts) {
				await show(text);
				expect(screen.queryByTestId("md-plain")).toBeNull();
			}
			expect(error).not.toHaveBeenCalled();
		} finally {
			jest.useRealTimers();
		}
	});
});
