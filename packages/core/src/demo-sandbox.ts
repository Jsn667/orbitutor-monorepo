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

/** The same hosts as CSP sources. The policy of the app's pages uses them too. */
export const DEMO_CDN_SOURCES = DEMO_CDN_HOSTS.map((host) => `https://${host}`).join(" ");

export const DEMO_CSP = [
	"default-src 'none'",
	`script-src 'unsafe-inline' 'unsafe-eval' ${DEMO_CDN_SOURCES}`,
	`style-src 'unsafe-inline' ${DEMO_CDN_SOURCES}`,
	`font-src data: ${DEMO_CDN_SOURCES}`,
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
 * The first script of the demo frame. The CSP does not cover WebRTC, and it
 * does not stop a `srcdoc` child frame, which has its own WebRTC. Thus the
 * script removes WebRTC, and an observer removes each child frame before that
 * frame can run a script.
 *
 * This is a second layer in the same page as the demo, not a rule of the
 * browser. It captures each built-in before the demo runs, and calls them
 * only through the captured `apply`, because a demo can replace them. The
 * known gaps are in docs/adr/0006-demo-network-block.md. It is in strict mode:
 * without it, a function of the demo can read the callers of our functions and
 * their arguments, for example the observer.
 *
 * Workers are undefined, because the CSP blocks them with a late event. A
 * library that looks for `Worker` then uses its fallback, and a demo can use
 * the name for its own class. A beacon does
 * nothing: the CSP would block it, and the learner cannot miss it.
 *
 * `tab` stops the browser's own action for a click with another button or
 * with a key: on a link, the browser opens a new tab, and no sandbox rule
 * stops that request. It runs first, because a demo can stop the event later.
 * `document.open()` removes all listeners, and `write` can open the document
 * too. Thus `again` sets ours again directly after them. An event with a secret
 * name shows whether ours are gone. An open can run code of a custom element
 * that it removes, so `again` opens until the document was empty before.
 * `stopImmediatePropagation` calls `tab` too. It stops each click with another
 * button. It permits a primary click with a key only when it is `safe`:
 * the path has no link, and its first element is on the list of controls,
 * shapes and common text elements. Other elements can hide a link, for example
 * a `<use>` or a custom element. Shadow roots are always open, because the path
 * does not show a link in a closed one. A closed root from the HTML parser
 * stays a known gap for a click with a key (ADR 0006).
 *
 * `dropped()` tells the bridge below about a removed frame. It runs after the
 * removal and can throw: the demo can change what it uses.
 */
const GUARD = `var w=window,d=document,E=Element.prototype,apply=Reflect.apply,define=Object.defineProperty;
Object.getOwnPropertyNames(w).forEach(function(n){
var work=/^(Shared)?Worker$/.test(n);
if(work||/RTC/.test(n))try{define(w,n,{configurable:work,set:function(v){if(work)define(w,n,{value:v,writable:true})},get:function(){if(work)worker=Date.now()}})}catch(e){}});
define(Navigator.prototype,"sendBeacon",{value:function(){return true}});
var getter=function(type,name){return Object.getOwnPropertyDescriptor(type.prototype,name).get};
var nodeType=getter(Node,"nodeType"),added=getter(MutationRecord,"addedNodes"),size=getter(NodeList,"length");
var remove=E.remove,matches=E.matches,find=E.querySelectorAll,FRAMES=["iframe,frame,object,embed"],NONE=[];
var drop=function(n){apply(remove,n,NONE);try{dropped(n)}catch(e){}};
var clean=function(n){
if(apply(nodeType,n,NONE)!==1)return;
if(apply(matches,n,FRAMES))return drop(n);
var list=apply(find,n,FRAMES),count=apply(size,list,NONE);
for(var i=0;i<count;i++)drop(list[i])
};
var event=Event.prototype,prevent=event.preventDefault,stop=event.stopImmediatePropagation,on=w.addEventListener;
var keys=[],names=["button","ctrlKey","metaKey","shiftKey","altKey"];
for(var j=0;j<5;j++)keys[j]=getter(MouseEvent,names[j]);
var path=event.composedPath,LINK=["a,area"],SAFE=["input,label,summary,button,select,textarea,option,canvas,svg,circle,rect,path,ellipse,line,polygon,polyline,text,g,tspan,td,th,tr,li,img,b,i,em,strong,small,code,span,div"];
var safe=function(e){
var p=apply(path,e,NONE);
if(!apply(matches,p[0],SAFE))return false;
for(var i=0;i<p.length;i++){
if(p[i]===d)return true;
if(apply(nodeType,p[i],NONE)===1&&apply(matches,p[i],LINK))return false
}};
var tab=function(e){
try{if(!apply(keys[0],e,NONE)&&safe(e))return}catch(x){}
try{for(var i=0;i<5;i++)if(apply(keys[i],e,NONE))return apply(prevent,e,NONE)}catch(x){}};
define(event,"stopImmediatePropagation",{writable:false,configurable:false,value:function(){tab(this);apply(stop,this,NONE)}});
var Signal=Event,fire=w.dispatchEvent,text=String,name="demo"+Math.random(),alive,mark=function(){alive=1};
var arm=function(){apply(on,w,[name,mark]);apply(on,w,["click",tab,true]);apply(on,w,["auxclick",tab,true]);apply(on,w,["click",link,true])};
arm();
var page=Document.prototype,open=page.open,blank=page.write,first=getter(Node,"firstChild");
var again=function(){
alive=0;
apply(fire,w,[new Signal(name)]);
if(alive)return;
do{var n=apply(first,d,NONE);apply(open,d,NONE)}while(n);
arm()
};
define(page,"open",{writable:false,configurable:false,value:function(){var result=apply(open,this,arguments);again();return result}});
["write","writeln"].forEach(function(n){
var write=page[n];
define(page,n,{writable:false,configurable:false,value:function(){
for(var i=0;i<arguments.length;i++)arguments[i]=text(arguments[i]);
apply(blank,this,[""]);
again();
return apply(write,this,arguments)
}})});
var observer=new MutationObserver(function(records){
arm();
for(var i=0;i<records.length;i++){
var list=apply(added,records[i],NONE),count=apply(size,list,NONE);
for(var k=0;k<count;k++)clean(list[k])
}});
var observe=MutationObserver.prototype.observe,attach=E.attachShadow,ALL={__proto__:null,subtree:true,childList:true};
var watch=function(root){apply(observe,observer,[root,ALL])};
watch(d);
define(E,"attachShadow",{writable:false,configurable:false,value:function(init){var root=apply(attach,this,[{__proto__:init,mode:"open"}]);watch(root);return root}});`;

/**
 * The bridge to the card. It sends `demo-resize` (the card sets the frame
 * height), `demo-error` (an uncaught error) and two signs of the block:
 *
 * - `demo-blocked`: the demo is broken. An uncaught error came less than two
 *   seconds after a blocked script or request (`message` has its text), or
 *   the demo made a worker, or there is nothing to see.
 * - `demo-partial`: the demo runs, and a part is missing: a request, a
 *   script, a sound, a video, a frame, or an image that has a size on the
 *   page. A rejected request is not an error of the demo's own code. The same
 *   is true for a worker in a promise: MathJax 4 shows its formulas without it.
 *
 * It sends nothing for a blocked style, font, prefetch, beacon or pixel, and
 * nothing for "ResizeObserver loop", which is not an error of the demo. The
 * wait of 100 ms is necessary: the event of the policy can come after the
 * error, and a demo can hide an image that did not load.
 *
 * `link` runs on a normal click on a link. It is for comfort and is not a
 * guard: the outer page stops the navigation too, but that destroys the demo.
 * It acts last, after the handlers of the demo, and does nothing when the
 * demo has its own action for the link. A demo that stops the event gets no
 * movement. A click that opens a tab is the work of `tab` in the guard.
 */
const BRIDGE = `var later=window.setTimeout,now=Date.now;
var send=function(m){try{parent.postMessage(m,"*")}catch(e){}};
var at=0,worker=0,told={},looking=false;
var near=function(time){return now()-time<2000};
var tell=function(type,text){if(!told[type]){told[type]=1;send({type:"demo-"+type,message:text})}};
var part=function(){tell("partial")};
var broken=function(text){return near(at)||near(worker)&&/not a constructor/.test(text)};
var empty=function(){
var b=document.body;
if(!b)return true;
if(b.innerText.trim()||b.querySelector("canvas,svg,video,audio,input,button,select,textarea,progress,meter"))return false;
return !Array.prototype.some.call(b.querySelectorAll("img"),function(i){return i.naturalWidth>0})
};
var blocked=function(){
if(looking)return;
looking=true;
later(function(){looking=false;if(empty())tell("blocked")},1500)
};
var dropped=function(n){blocked();if(/^http/.test(n.src||n.data))part()};
document.addEventListener("securitypolicyviolation",function(e){
var what=e.effectiveDirective;
if(/^(script|connect)/.test(what))at=now();
if(/^(connect|media)/.test(what))part();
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
var t=e.target,n=t&&t.tagName,text=e.message||String(e);
if(/^ResizeObserver loop/.test(text))return;
later(function(){
if(n){
if(n==="SCRIPT"&&near(at))t.src?part():tell("blocked");
if(/^ima?ge?$/i.test(n)&&/^http/.test(t.src||t.href?.baseVal)){var r=t.getBoundingClientRect();if(r.width>2&&r.height>2)part()}
}else if(broken(text))tell("blocked",text);
else send({type:"demo-error",message:text})
},100)
},true);
window.addEventListener("unhandledrejection",function(e){
var r=e.reason,text=String(r&&r.message||r);
later(function(){if(broken(text)){if(!near(at)||/fetch|load failed|network ?error/i.test(text))part();else tell("blocked",text)}},100)
});
var link=function(e){
var path=e.composedPath(),i=0,h,top;
while(i<path.length&&!(/^(a|area)$/i.test(path[i].tagName)&&(h=path[i].getAttribute("href")??path[i].getAttribute("xlink:href"))!==null))i++;
if(i===path.length||e.defaultPrevented)return;
if(e.eventPhase===1){
window.removeEventListener("click",link);
window.addEventListener("click",link);
return ["stopPropagation","stopImmediatePropagation"].forEach(function(n){var stop=e[n];define(e,n,{configurable:true,writable:true,value:function(){e.preventDefault();stop.call(e)}})})
}
e.preventDefault();
if(h[0]!=="#")return;
location.hash=h;
if(h[1])return document.querySelector(":target")?.scrollIntoView();
top=document.createElement("i");
document.documentElement.prepend(top);
top.scrollIntoView({block:"nearest"});
top.remove()
};
later(post,50);
later(post,400);`;

export const DEMO_FRAME_SCRIPT = `(function(){"use strict";
${BRIDGE}
${GUARD}
})();`;

/**
 * The script of the outer page. It passes the bridge messages of the demo
 * frame to the card. It keeps the last message of each type, because a demo
 * can start before the card listens: the card then sends `demo-hello`. It
 * also sees when the policy stops a navigation of the demo frame: the browser
 * then shows its own error page in that frame.
 */
const OUTER_SCRIPT = `(function(){"use strict";
var types=["demo-resize","demo-error","demo-blocked","demo-partial"],last={};
var post=function(m){if(parent!==window)parent.postMessage(m,"*")};
var send=function(m){last[m.type]=m;post(m)};
window.addEventListener("message",function(e){
if(!e.data)return;
if(e.source===parent&&e.data.type==="demo-hello")return types.forEach(function(t){if(last[t])post(last[t])});
var f=document.querySelector("iframe");
if(f&&e.source===f.contentWindow&&types.indexOf(e.data.type)>=0)send(e.data)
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
 *   A stopped navigation destroys the demo. Thus our script handles a click
 *   on a link: it goes to a `#place` or the top and stops all other links.
 */
export function demoSandboxPage(html: string): string {
	const inner = `${HEAD}<script>${DEMO_FRAME_SCRIPT}</script>${html}`;
	return (
		`${HEAD}<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>` +
		`<script>${OUTER_SCRIPT}</script></head>` +
		`<body><iframe title="Demo" sandbox="allow-scripts" scrolling="no" srcdoc="${escapeAttr(inner)}"></iframe></body></html>`
	);
}
