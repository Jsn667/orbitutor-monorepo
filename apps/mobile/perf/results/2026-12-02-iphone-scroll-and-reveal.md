# iPhone: WebKit count, long scroll and the reveal (2026-12-02)

Issue 24 part D: the parked steps of issue 21 slice B. Rule (user, 2026-12-02): measure first, and fix only when a measurement shows harm.

## Setup

- iPhone 13 Pro Max (6 GB), iOS 27.2.1. Release build of `de8eacc` (the code of master `403cc0e`), `com.orbitutor.app`.
- The user's real sessions through the installed OrbiTutor 0.8.0 on the Mac.
- No USB cable (the iPhone port is broken). Instruments (Xcode 26.6, `xctrace` 16.0) records over Wi-Fi.
- Gotchas:
  - `xctrace` shows the iPhone as offline until a `devicectl` call wakes the Wi-Fi link. Run `xcrun devicectl device info details --device <id>` just before `xctrace record`.
  - A 300 s recording of all processes with the `os_log` instrument hung for 25 minutes while it saved ("dylibs overlap"). The data was lost. A recording that attaches to OrbiTutor, with Time Profiler, Hitches and Activity Monitor, saves in about 1 minute.
  - Memory stops: `xcrun devicectl device info files --device <id> --domain-type systemCrashLogs` lists the `JetsamEvent-*.ips` reports.

## Step 1: WebKit process count (6 open-and-back cycles)

Raw data: `2026-12-02-iphone-webkit-count.log` (poll every 5 s with `devicectl device info processes`: total, the WebContent process ids, the OrbiTutor process id).

- Two WebContent processes stayed after OrbiTutor quit, so they belong to another app. The base count is 2.
- 4 opens of the longest session (411 messages) reached the end. Each open started 6 islands.
- Open 1: 6 new processes, which did not end. Open 2: no new processes (WebKit used them again). Open 3: 6 new, ended about 9 s later. Open 4: 6 new, which stayed.
- On the list for more than 2 minutes: 12 OrbiTutor WebContent processes, with no change. November: 11.
- Result: the count does not grow with each open. By the rule of issue 21, this is a WebKit process cache. The leak finding is closed.

## Step 2: long scroll up (recording B, 11:38:27 to 11:40:58)

The user opened the longest session and scrolled up at a normal speed for about 90 s, then went back to the list.

- **Memory stops: none.** The newest `JetsamEvent` report on the iPhone is from 2026-11-30. No new WebKit crash report. The scroll of 10:54 (first recording, data lost) also gave no report.
- **OrbiTutor memory (physical footprint) grows with the scroll distance:** about 460 MiB before the scroll, 725 MiB at 30 s, 1014 MiB at 60 s, a maximum of 1122 MiB, and 611 MiB back on the list. The WebKit processes are separate processes and are not in this number.
- **Hitches (late frames):** 402 in 150 s. 373 are 17 ms or less (one or two frames at 120 Hz), 22 are 17 to 33 ms, 6 are 33 to 100 ms, and 1 is 183 ms (the open). Hitch time for each 10 s: about 10 ms/s for most of the scroll, and 90 to 150 ms/s from 90 s to 120 s. Apple calls more than 10 ms/s critical.
- **Main thread:** busy 55% (scroll 23 to 90 s) and 58% (90 to 125 s). About 70% of that time is in `updateClippedSubviewsWithClipRect` (27.7 s of 37.1 s, then 12.9 s of 20.4 s). React Native 0.88 runs this walk over all views in the scroll content for each 44 pt of scroll (`RCTScrollViewComponentView _remountChildrenIfNeeded`, then `UIView+ComponentViewProtocol` for each subview). The transcript window only grows when older pages load, so each page makes the walk longer.
- **JS thread:** 11% busy (23 to 90 s) and 35% (90 to 125 s): React render, view creation and layout of the new pages.
- Cause (from the code): the paged transcript (issue 21 slice D, D-014) adds older pages at the top and never removes far rows. All rows that were drawn stay mounted until the session closes. The mounted views cost memory and make the clip walk longer.

What this does not show yet: harm. No memory stop came on this 6 GB iPhone, and the user did not report a stutter. An iPhone with 4 GB has a lower memory limit for each app. No such device was measured.

## Step 3: the reveal of the longest session (the open at 11:38:44, recording B)

Marks of the open (ms from the tap): fetched 185, parsed 717, drawn 1941, idle 4299, end 4529. 6 islands. Raw data: `de8eacc-release-iPhone-13-Pro-Max.json`.

| Phase                 | Wall time | JS thread busy                                                        | Main thread busy                                            |
| --------------------- | --------- | --------------------------------------------------------------------- | ----------------------------------------------------------- |
| Fetch and parse       | 717 ms    | 502 ms (JS 454, GC 46)                                                | 64 ms                                                       |
| First transcript draw | 1224 ms   | 1217 ms (JS 960, Yoga and text measure 138, GC 96, shadow nodes 22)   | 12 ms                                                       |
| Reveal to idle        | 2358 ms   | 2230 ms (JS 1412, Yoga and text measure 599, GC 150, shadow nodes 46) | 797 ms (mount views 368, draw text 261, Core Animation 128) |

- The reveal is JS thread work: the JS thread is busy 95% of the time. The island WebViews run in other processes and are not on these threads.
- The medium session (240 messages, 0 islands) has the same pattern: reveal 1.3 to 2.0 s in the 3 opens of 11:37:54 to 11:38:23.
- Limit: a Release build has no JS function names in a native profile. To split the 1.4 s of JS by component, a Hermes sampling profile is necessary.
