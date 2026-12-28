# 0007. A network policy for the pages of the desktop and the web app

- Status: accepted (2026-12-27, merged into `feat/learning` in PR #64)

## Context

The teacher model writes Mermaid diagrams, and the app puts the SVG into the page itself. The model reads the chat, learner files and web pages. Thus a hostile file can make it write a diagram with a remote image or a remote style. The browser then sends a request with no click, and the address can contain lesson text. Mermaid's `securityLevel: "strict"` permits this. Mermaid also loads the picture of an image node during the render, so a filter of the finished SVG is too late.

## Decision

1. Each page of both apps has a Content-Security-Policy from one function, `pageCsp` in `packages/server/src/server/page-csp.ts`. The shared Next config sets it on every path. The browser enforces it, whatever way the content uses.
2. The policy limits images, media, fonts and style sheets. It has no rule for scripts, frames or `fetch`, so plugins and the app code do not change.
   - Images and media: the app itself, `data:` and `blob:`.
   - Fonts: the app itself, `data:` and the three CDN hosts of the demos.
   - Style sheets: the app itself, inline styles and the same three CDN hosts. A demo is a `srcdoc` frame, and it inherits the policy of the page. The list of hosts is `DEMO_CDN_HOSTS` in `packages/core/src/demo-sandbox.ts`, and the demo policy (ADR 0006) uses the same list.
3. The web app shows the profile picture of the sign-in provider. `apps/web/proxy.ts` adds the exact address of that one picture to the policy of its owner's pages. It does not add the host, and it refuses a picture address whose host is not a plain host name or has a wildcard.
4. The renderer (`packages/ui/src/components/mermaid-render.ts`) is a second layer. It removes image and media elements from labels, refuses `themeCSS`, the font keys and filter settings from a diagram, and shows each image node that is not `data:` as a plain box with its label. Thus the diagram still shows.
5. `htmlLabels` stays on. With `htmlLabels: false`, 12 of 25 normal test diagrams changed, and labels showed `<sub>` or `<span>` as text. The policy does not need it.

## Consequences

- A new image, font or style source needs a change in `pageCsp`. Do not add a host that a model can choose, and do not add a wildcard host.
- A plugin or a theme cannot load from other hosts, except fonts and style sheets from the three CDN hosts:
  - Images and media: its own assets, `data:` and `blob:`.
  - Fonts: its own assets, `data:` and the three CDN hosts.
  - Style sheets: its own assets, inline styles and the three CDN hosts.
- The header of the Next config replaces a `Content-Security-Policy` that a route sets itself. A route with its own policy, such as a later demo route (ADR 0006), must be excluded from the path in `next-config.ts`. Its test must check the header as it arrives at the client.
- A diagram can still start a GET request to the app itself. Thus a GET route must not change data, and it must not fetch an address from the request.
- Some ways get past the second layer, for example a style in a label and an image node with an escaped key. Only the policy stops them. The escaped image node shows the error card.
- Model content can still start a request to the three CDN hosts if it gets a style sheet rule into the page. No tested way does this.
- The phone does not change. Its diagram page has its own policy with no network source.
