# Test list for the owner: `feat/learning`

Do these checks before you merge `feat/learning` into `main`. The automatic checks and the checks in the real apps are done. This list is for what only you can judge: does it feel right with real lessons?

## Start

Do all steps in this folder, with one app at a time (the desktop and the web app use the same port):

```bash
cd ~/Development/orbitutor-monorepo/.claude/worktrees/learning-owner-test
```

| App                    | Command                                                     | Stop   |
| ---------------------- | ----------------------------------------------------------- | ------ |
| Desktop                | `npm run dev -- desktop`                                    | Ctrl-C |
| Web                    | Start Docker, then `npm run dev:web`                        | Ctrl-C |
| Phone in the Simulator | `npm run dev -- desktop mobile`, then the phone steps below | Ctrl-C |

You do not need to run `npm ci` by hand. `npm run dev` runs it when a `package.json` or the lockfile changed. Before the phone steps, build the phone app again, because it has new native code: run `npm run dev -- mobile --install-only`, then `npm run ios -w apps/mobile`. When the app opens in the Simulator, stop that command with Ctrl-C. Then do the command in the table.

The phone steps:

1. Open the Simulator "iPhone 17" with iOS 26.5. It must have the new build from above.
2. Open OrbiTutor in the Simulator. If it shows a list of servers, select the one on port 8081.
3. This Simulator is paired with a test computer from our checks. In the phone settings, open "Where lessons run", and select "Forget this computer".
4. In the desktop window, open Settings, and select "Phone Access…". Select "Turn on", then "Show QR code", then "Copy pairing text".
5. Paste the text into the phone app, and select "Pair". Allow the phone on the desktop.

The lessons, the settings and the keys of these apps are in this folder. The desktop window keeps its own data in `~/Library/Application Support/OrbiTutor-dev`. Your real courses in `OrbiTutor` do not change. Real model calls cost money.

## All three apps

1. **Lesson and rings.** Start a lesson and answer until one plan step is complete. Open the plan. The step has a ring and the text "New".
2. **Step card.** Click the step. The card shows the summary and "Practice this step".
3. **Show in chat.** Click it on the card. The chat goes to the place where the step was taught.
4. **Practice.** Start the practice and solve the problem. Open the plan again. The ring and the due date changed.
5. **Double click.** Click a practice button two times, fast. Only one practice starts.
6. **Study days.** Look at the number, and open the calendar. Do the colors and the texts feel calm?

## New since 2026-12-28

- **Phone assistants (costs money).** Caution: these checks use a real key or your ChatGPT plan.
  1. In the phone app, open Settings, "General". Under "Developer: modes", turn on "On phone".
  2. Open Settings, "Where lessons run". Select "On this phone".
  3. Open Settings, "Providers". Add a key, or sign in with ChatGPT. For research with a search engine, add a Search key.
  4. Start a lesson. Ask the teacher for research, then for a demo, then for a figure.
  5. Look at each card: running, then finished or failed. End one assistant on its card.
- **Demo (desktop and web).** Ask for an interactive demo. It runs. A demo that needs data from the internet shows a message and does not load the data.
- **Diagram (desktop and web).** Ask for a Mermaid diagram. It shows as before. A picture from another website does not show.
- **Long lesson name (desktop, web and phone).** Rename a lesson with more than 200 characters. The name is cut at 200.

## Phone alone (new on 2026-12-30)

Caution: these checks use a real key or your ChatGPT plan. They cost money.

Caution: you cannot restore a deleted lesson before slice S7. Delete only test lessons.

Do steps 1 to 3 of "Phone assistants" above first. Then:

1. **Lesson.** Start a lesson. Answer until one plan step is complete.
2. **Due list.** Open the "Practice" tab. The step shows under "Due".
3. **Practice from a step.** Go back to the lesson. Open the lesson plan, tap the step, and select "Practice this step". Solve the problem. The ring of the step changes.
4. **Rename.** In the "Teach" tab, press and hold the lesson. Select "Rename", type a name, and select "Save".
5. **Folders.** Press and hold the lesson. Select "Move to folder…", then "New folder…". Type a name, and select "Save". The lesson shows in the folder.
6. **Folder menu.** Tap "…" on the folder, and select "Delete". The phone shows "Move the sessions out first." Move the lesson to "Not in a folder". Then delete the folder.
7. **Graph.** Open Settings, "Graph". Keep "Extraction" on, and set "Extraction chunk budget" to 500. Start a second lesson, and continue it for some replies. Open the "Graph" tab. New ideas show. Then delete the number in "Extraction chunk budget" to get the default again.
8. **Delete and keep the ideas.** In the "Teach" tab, press and hold one lesson, and select "Delete". Do not check "Also remove its graph traces". Select "Delete". The lesson leaves the list, and its ideas stay in the "Graph" tab.
9. **Delete with the ideas.** Delete the other lesson, and check "Also remove its graph traces". The ideas that only this lesson made leave the "Graph" tab.
10. **Stop during a reply.** Start a lesson, and send a message. When words show, tap the stop button, and select "Stop". The part of the reply stays.
11. **Stop before a reply.** Answer a question, and tap the stop button before words show. Select "Stop". "Try again" shows. Tap it, and the reply starts.

A practice session has no menu on the phone before S7.

## After one day or more

7. **Due list.** The desktop shows it on the home screen, the web app on the new chat screen, and the phone in the Practice tab. Click a step. After the practice, it leaves the list.
8. **Welcome back.** Open a lesson that you left 3 days ago or more. The card says where you were, and "Warm me up" starts a short practice.

## One app only

- **Desktop:** make the window narrow. The buttons at the top stay apart.
- **Desktop and web:** Settings, "Run setup again".
- **Desktop and web:** press Tab on the home screen (web: the new chat screen). The focus goes from the message box to the due list, to the study days, and back. Enter on a step starts its practice.
- **Web:** stop the app in the terminal (Ctrl-C) while a lesson is open, and send a message. The chat says that it could not reach the server.
- **Web:** click "Due practice" in the sidebar while a lesson is open.
- **Phone:** open a large plan. Is the text large enough when the plan fits the screen? Zoom with a double tap and with two fingers.
- **Phone:** pull a list down. The spinner shows only then.

## Not checked by the automatic checks

- The packaged desktop app (`OrbiTutor.app`) and a real iPhone. All checks used the development versions and the Simulator.
- The change of the day at midnight, and other time zones.
- "Practice whole topic" to its end with a real model.
- Dictation, and lessons from before this version with real data.

## Known, for later

- With very large text on the phone, the welcome card fills the screen (issue L5).
