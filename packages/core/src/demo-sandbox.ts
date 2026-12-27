/**
 * The network block of an interactive demo (rule 8 of the threat model). A
 * demo is model output. It can load scripts, style sheets and fonts from the
 * CDN hosts below, and nothing else. The desktop, the web app and the phone
 * use this one policy. The desktop and the web app also use this page, for
 * the lesson card and for the hidden test of a new demo.
 *
 * Pure strings: no DOM and no imports, because the phone bundles this file.
 */

/** The hosts that a demo can load scripts, style sheets and fonts from. */
export const DEMO_CDN_HOSTS = ["cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com"] as const;

const CDN = DEMO_CDN_HOSTS.map((host) => `https://${host}`).join(" ");

export const DEMO_CSP = [
	"default-src 'none'",
	`script-src 'unsafe-inline' 'unsafe-eval' ${CDN}`,
	`style-src 'unsafe-inline' ${CDN}`,
	`font-src data: ${CDN}`,
	"img-src data: blob:",
	"media-src data: blob:",
	"connect-src 'none'",
	"frame-src 'none'",
	"child-src 'none'",
	"worker-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
].join("; ");

/** True for a URL that a demo page can request: in-memory data or a CDN host. */
export function isDemoRequestAllowed(url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (["data:", "blob:", "about:"].includes(parsed.protocol)) return true;
	return (DEMO_CDN_HOSTS as readonly string[]).some((host) => parsed.origin === `https://${host}`);
}

/**
 * The first script of the demo frame. The CSP does not cover WebRTC, so the
 * script removes it here, and removes each child frame, because a child frame
 * has its own WebRTC. An observer runs before a new child frame can run a
 * script. This is a second layer and not a full guard: a closed declarative
 * shadow root hides a child frame from the observer, and no page script can
 * stop a preconnect, a DNS lookup or Chrome's `<link rel="prerender">`.
 *
 * `blocked()` tells the bridge below that the block stopped something.
 */
const GUARD = `var w=window,d=document,E=Element.prototype;
["RTCPeerConnection","webkitRTCPeerConnection","RTCDataChannel","RTCRtpSender","RTCRtpReceiver","RTCRtpTransceiver","RTCIceCandidate","RTCSessionDescription"].forEach(function(n){
try{Object.defineProperty(w,n,{value:undefined,writable:false,configurable:false})}catch(e){}});
var remove=E.remove,matches=E.matches,find=E.querySelectorAll,each=Array.prototype.forEach,FRAMES="iframe,frame,object,embed";
var drop=function(n){remove.call(n);blocked()};
var clean=function(n){
if(n.nodeType!==1)return;
if(matches.call(n,FRAMES))return drop(n);
each.call(find.call(n,FRAMES),drop)
};
var observer=new MutationObserver(function(records){each.call(records,function(r){each.call(r.addedNodes,clean)})});
var observe=MutationObserver.prototype.observe,attach=E.attachShadow;
var watch=function(root){observe.call(observer,root,{subtree:true,childList:true})};
watch(d);
Object.defineProperty(E,"attachShadow",{writable:false,configurable:false,value:function(init){var root=attach.call(this,init);watch(root);return root}});`;

/**
 * The bridge to the card: `demo-resize` (the card sets the frame height),
 * `demo-error` (an uncaught error) and `demo-blocked` (the network block
 * broke the demo). A blocked request alone sends nothing: the demo can work
 * without it. These signs show that the demo is broken:
 * - an uncaught error, a rejected promise or a module that does not load,
 *   after a blocked script, connection or worker;
 * - a blocked worker, because a worker holds the demo's own code;
 * - nothing to see a moment after the block.
 */
const BRIDGE = `var send=function(m){try{parent.postMessage(m,"*")}catch(e){}};
var needed=false,told=false,looking=false;
var tell=function(){if(!told){told=true;send({type:"demo-blocked"})}};
var empty=function(){
var b=document.body;
if(!b)return true;
if(b.innerText.trim()||b.querySelector("canvas,svg,video,audio,input,button,select,textarea,progress,meter"))return false;
return !Array.prototype.some.call(b.querySelectorAll("img"),function(i){return i.naturalWidth>0})
};
var blocked=function(){
if(looking)return;
looking=true;
setTimeout(function(){looking=false;if(empty())tell()},1500)
};
document.addEventListener("securitypolicyviolation",function(e){
var what=e.effectiveDirective||"";
if(/^(script|connect|worker)-src/.test(what))needed=true;
if(/^worker-src/.test(what))tell();
blocked()
});
var post=function(){
var b=document.body;
if(!b){if(document.readyState!=="loading")send({type:"demo-resize",height:document.documentElement.scrollHeight});return}
var h=Math.max(b.scrollHeight,b.getBoundingClientRect().height);
var cs=getComputedStyle(b);
h+=(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0);
send({type:"demo-resize",height:Math.ceil(h)})
};
if(typeof ResizeObserver!=="undefined"){new ResizeObserver(post).observe(document.documentElement)}
window.addEventListener("resize",post);
window.addEventListener("load",post);
window.addEventListener("error",function(e){
var t=e.target,module=t&&t.tagName==="SCRIPT"&&t.type==="module";
if(t&&t!==window&&!module)return;
setTimeout(function(){if(needed)tell();else if(!module)send({type:"demo-error",message:e.message||String(e)})},100)
},true);
window.addEventListener("unhandledrejection",function(){setTimeout(function(){if(needed)tell()},100)});
setTimeout(post,50);
setTimeout(post,400);`;

export const DEMO_FRAME_SCRIPT = `(function(){
${BRIDGE}
${GUARD}
})();`;

/**
 * The script of the outer page. It passes the bridge messages of the demo
 * frame to the card. It also sees when the policy stops a navigation of the
 * demo frame: the browser then shows its own error page in that frame.
 */
const OUTER_SCRIPT = `(function(){
var types=["demo-resize","demo-error","demo-blocked"];
var send=function(m){if(parent!==window)parent.postMessage(m,"*")};
window.addEventListener("message",function(e){
var f=document.querySelector("iframe");
if(f&&e.source===f.contentWindow&&e.data&&types.indexOf(e.data.type)>=0)send(e.data)
});
document.addEventListener("securitypolicyviolation",function(e){if(/^frame-src/.test(e.effectiveDirective||""))send({type:"demo-blocked"})});
})();`;

const HEAD =
	`<!doctype html><html><head><meta charset="utf-8">` +
	`<meta http-equiv="Content-Security-Policy" content="${DEMO_CSP}">` +
	`<meta name="viewport" content="width=device-width, initial-scale=1">`;

const escapeAttr = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * The page that runs a demo: our own page with one sandboxed frame.
 * - The frame's document starts with our doctype, our CSP and our script,
 *   before the first byte of the model HTML. A CSP in the demo can only add
 *   limits. The parser ignores the demo's own doctype and `<head>` tag.
 * - A CSP does not stop a document that navigates itself. The outer page
 *   does: its `frame-src 'none'` applies to each navigation of the frame.
 */
export function demoSandboxPage(html: string): string {
	const inner = `${HEAD}<script>${DEMO_FRAME_SCRIPT}</script>${html}`;
	return (
		`${HEAD}<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>` +
		`<script>${OUTER_SCRIPT}</script></head>` +
		`<body><iframe sandbox="allow-scripts" scrolling="no" srcdoc="${escapeAttr(inner)}"></iframe></body></html>`
	);
}
