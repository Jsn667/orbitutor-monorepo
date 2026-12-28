/**
 * Keeps a group above the keyboard (Settings, Providers). iOS scrolls only the
 * field with the cursor into view, so the button under it stayed behind the
 * keyboard. `RevealScroll` is the scroll view of a Screen.
 */
import {
	createContext,
	useContext,
	useEffect,
	useRef,
	useState,
	type ComponentProps,
	type ComponentRef,
	type ReactNode,
} from "react";
import { Keyboard, ScrollView, View } from "react-native";

import { SPACE } from "./spacing";

type Group = ComponentRef<typeof View>;
const RevealContext = createContext<(group: Group) => void>(() => {});

export function RevealScroll(props: ComponentProps<typeof ScrollView>) {
	const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
	const offset = useRef(0);
	const [reveal] = useState(() => (group: Group) => {
		const keyboard = Keyboard.metrics();
		if (!keyboard) return;
		group.measureInWindow((_x, y, _width, height) => {
			const covered = y + height + SPACE.md - keyboard.screenY;
			if (covered > 0) scroll.current?.scrollTo({ y: offset.current + covered, animated: true });
		});
	});
	return (
		<RevealContext value={reveal}>
			<ScrollView
				ref={scroll}
				automaticallyAdjustKeyboardInsets
				keyboardShouldPersistTaps="handled"
				scrollEventThrottle={16}
				onScroll={(event) => {
					offset.current = event.nativeEvent.contentOffset.y;
				}}
				{...props}
			/>
		</RevealContext>
	);
}

/** A field and the button that belongs to it. */
export function AboveKeyboard({ children, gap }: { children: ReactNode; gap: number }) {
	const reveal = useContext(RevealContext);
	const group = useRef<Group>(null);
	const active = useRef(false);
	const show = useRef(() => {
		if (active.current && group.current) reveal(group.current);
	});
	useEffect(() => {
		const sub = Keyboard.addListener("keyboardDidShow", show.current);
		return () => sub.remove();
	}, []);
	return (
		<View
			ref={group}
			style={{ gap }}
			onFocus={() => {
				active.current = true;
				show.current();
			}}
			onBlur={() => {
				active.current = false;
			}}
		>
			{children}
		</View>
	);
}
