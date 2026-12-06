/**
 * The response headers of every page (proxy.ts). The page runs only Next's
 * own scripts, each with the request's nonce; everything else loads from
 * this site only. public/_headers sends the same headers, without the
 * nonce, for the static files that Cloudflare serves directly.
 */
export function contentSecurityPolicy(nonce: string, dev = false): string {
	return [
		"default-src 'none'",
		`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
		`style-src 'self'${dev ? " 'unsafe-inline'" : ""}`,
		"img-src 'self'",
		"media-src 'self'",
		`connect-src 'self'${dev ? " ws:" : ""}`,
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors 'none'",
	].join("; ");
}

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"Referrer-Policy": "no-referrer",
	"X-Content-Type-Options": "nosniff",
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Resource-Policy": "same-origin",
	"Permissions-Policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
};
