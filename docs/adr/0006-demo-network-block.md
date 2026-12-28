# 0006. One network block for the demos of all apps

- Status: accepted (2026-12-27; the owner approved the block and its cost: a demo that loads data from the internet stops working)

## Context

A demo is HTML and JavaScript that a model wrote. It can contain text of the lesson. The phone gave its demos a strict CSP (D-018 in `apps/mobile/docs/DECISIONS.md`). The desktop and the web app gave them only `sandbox="allow-scripts"`. Thus a demo could send data to any host, and it could send requests to the learner's local network.

## Decision

1. The policy is one constant, `DEMO_CSP` in `packages/core/src/demo-sandbox.ts`. The desktop, the web app and the phone import it. It permits scripts, style sheets and fonts from `cdn.jsdelivr.net`, `unpkg.com` and `cdnjs.cloudflare.com`, and `data:` and `blob:` media. It blocks all other sources, child frames and workers. On the desktop and in the web app, the demo also inherits the policy of the page (ADR 0007), which permits the same CDN hosts. There, our script also makes `Worker` undefined, so that a library uses its fallback.
2. The desktop and the web app show `demoSandboxPage(html)`. This is our own outer page with one sandboxed frame. The frame's document starts with our CSP and our script, before the first byte of the demo. The outer page is necessary because a CSP does not stop a document that navigates itself: the `frame-src 'none'` of the outer page does.
3. A CSP does not cover WebRTC, and `frame-src 'none'` and `child-src 'none'` do not stop a `srcdoc` child frame, which has its own WebRTC (measured). Two layers cover this:
   - The browser enforces: the desktop shell sets the WebRTC policy `disable_non_proxied_udp` for all its pages, and the hidden test starts Chromium with `--webrtc-ip-handling-policy=disable_non_proxied_udp`. This stops UDP.
   - Only our script does this: it removes WebRTC from the demo and removes each child frame. The script is in the same page as the hostile code. Thus it is a second layer. Its guard calls only built-ins that it captured before the demo runs. It is in strict mode, so that the demo cannot read our functions and their arguments from a function that we call.
4. The hidden test of a new demo runs the same page, in the same sandbox. Thus a demo that the block breaks fails its test before the learner sees it. The web app's test browser stays stricter: it has no network at all, thus also no CDN.
5. The card has two levels. When the block breaks a demo, the error row says that the demo does not work here. When the demo runs and a part is missing, a small line says that some parts are blocked. Each level has a button that asks the teacher for a repair. A blocked style, font, prefetch, beacon or pixel shows nothing. The rules are in the comment of `BRIDGE` in `demo-sandbox.ts`.
6. A stopped navigation destroys the demo. Thus our script handles each click on a link: it goes to a `#place` or to the top of the demo, and stops all other links. A handler of the demo runs first. This part is for comfort.
7. In Chrome, a middle click or a click with a key on a link opens a new tab with a request, also from a sandboxed frame. Our script tries to stop the browser action for such a click before a listener of the demo runs. It is a second layer in the page of the demo, and a hostile demo can find a way around it. Known: a link in a declarative closed shadow root. It permits a click with a key only on a list of controls, drawing shapes and common text elements that are not in a link. Electron 44 opens nothing from a sandboxed frame (measured).

## Consequences

- These demos stop working: demos that load data, images, sound or a library from another host, demos with a web worker or a nested frame, and links to other pages.
- The CDN operators see the learner's IP address and the address of each file that a demo loads.
- Known gaps, measured with Chrome 159 and Electron 44. A `srcdoc` page cannot close them:
  - Chrome (web app): `<link rel="prerender">` still sends one GET request with a full address. A hostile demo can send lesson text with it. The request carries the `SameSite=Lax` cookies of the target site. Electron does not do this.
  - Chrome (web app): `<link rel="preconnect">` and a blocked navigation still open a connection to the host, with no request. Chrome and Electron: `<link rel="dns-prefetch">` still asks DNS for a host name. Text in a host name can leave in this way. The owner accepted a host name that leaves in this way on the phone too (D-018). Since then, the phone limits its connections on iOS 17 and later (D-031).
  - A child frame in a declarative shadow root (`<template shadowrootmode>`) is hidden from our script and keeps its own WebRTC. In the web app it can send data to any host. In the desktop app only TURN over TCP stays open for it.
  - All apps: the path of a CDN request can hold data, and a demo can run any npm package or GitHub file from the CDN hosts.
- Follow-up, before the web app has real users: serve the outer page from a static route of the web app with this response header. It closes prerender, WebRTC, DNS and preconnect in Chrome 159 (measured in the audit of this change). A `<meta>` tag has no effect. Do not send the header in the desktop app: in Electron 44 it made a page with WebRTC hang. The route is static, so the page must get the demo HTML in another way, for example with `postMessage`. Nobody has measured that part.

  `Connection-Allowlist: ("https://cdn.jsdelivr.net/*" "https://unpkg.com/*" "https://cdnjs.cloudflare.com/*")`
- **An action of the learner on hostile content can open a link in the web app.** This is one class of gap: any mouse button, a click with a key, the context menu, or a drag. Our script makes the clicks harder to use, and does not prove that they are impossible. Examples outside the page: "Open link in new tab" in the context menu of the browser, or a drag of a link to the tab bar. The address of the link can hold data. No page script can stop this (not tested). `Connection-Allowlist` covers a new tab in one measured case: in Chrome 159, a Cmd click on a link in a closed shadow root of a served page sent nothing. The context menu, a drag and the other keys are not measured with the header.
- A known way in this class: a click with Cmd, Ctrl, Shift or Alt can still send a request; Cmd, Ctrl and Shift open a tab or a window. This needs a click of the learner on hostile content that hides its link from scripts in a declarative closed shadow root. Measured in Chrome 159 on a Mac, but not for Ctrl. The middle, right, back and forward buttons sent nothing there in our tests. We accept this gap, so that a click with a key works on the common elements of a demo, and we add no more script for this class. The desktop app opens nothing (the sandbox of Electron).
- A click that a script makes opens no tab and sends no request (measured in Chrome 159 and Electron 44: 45 cases, with and without a click of the learner, also for a link outside the document or in a shadow root). The sandbox has no `allow-popups`, and the outer page stops the navigation. Thus the script needs no guard for it. Only a real middle click or a real click with a key passes the sandbox of Chrome.
- A demo that the learner downloads has no block when the learner opens the file.
- Firefox and Safari were not tested.
