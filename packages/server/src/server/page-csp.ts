/**
 * The Content-Security-Policy of the app's pages (docs/adr/0007-page-network-policy.md).
 * It limits only the resources that shown content can start with no click:
 * images, media, fonts and style sheets. It is the browser's own stop for
 * model output that becomes part of the page, for example a Mermaid diagram.
 * It has no script, connect or frame rule, so those do not change.
 */

/**
 * A demo is a `srcdoc` frame, and it inherits this policy. Demos can load
 * style sheets and fonts from these hosts (rule 8 of the threat model), so the
 * page must permit them too.
 */
const DEMO_CDN = "https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com";

/**
 * One exact https image as a CSP source, or null. A CSP source has no query,
 * so the browser accepts each query on this path. A path that ends in "/"
 * permits all files below it, thus it is refused. A host name can contain
 * "*" or ";", which have a meaning in a policy, thus only a plain host passes.
 */
function exactImage(url: string): string | null {
	if (!URL.canParse(url)) return null;
	const { protocol, host, origin, pathname } = new URL(url);
	if (protocol !== "https:" || !/^[a-z0-9.-]+(:\d+)?$/.test(host) || pathname.endsWith("/")) return null;
	return origin + pathname.replace(/[;,]/g, (character) => encodeURIComponent(character));
}

/** The policy. `picture` is the signed-in user's profile picture (web app). */
export function pageCsp(picture?: string | null): string {
	const image = picture ? exactImage(picture) : null;
	return [
		`img-src 'self' data: blob:${image ? ` ${image}` : ""}`,
		"media-src 'self' data: blob:",
		`font-src 'self' data: ${DEMO_CDN}`,
		`style-src 'self' 'unsafe-inline' ${DEMO_CDN}`,
	].join("; ");
}
