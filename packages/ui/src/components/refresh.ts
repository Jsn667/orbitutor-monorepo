"use client";

import { useCallback, useEffect, useRef } from "react";

/** A read that runs one time at once. A call during a read gives one more read
 *  at the end, because the answer can be older than the reason of the call. */
export function useOneAtATime(read: () => Promise<void>): () => Promise<void> {
	const state = useRef({ isRunning: false, isAsked: false });
	return useCallback(async () => {
		const now = state.current;
		now.isAsked = true;
		if (now.isRunning) return;
		now.isRunning = true;
		try {
			while (now.isAsked) {
				now.isAsked = false;
				await read();
			}
		} finally {
			now.isRunning = false;
		}
	}, [read]);
}

const PAUSE_MS = 250;
/** Calls `work` one time after the last one of many events. */
export function useAfterPause(work: () => void): () => void {
	const latest = useRef(work);
	latest.current = work;
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	return useCallback(() => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => latest.current(), PAUSE_MS);
	}, []);
}
