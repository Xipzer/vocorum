// What the machine's bot adds to a site's pages (the Kimaki fork, workspace-relay.ts NAV_SCRIPT, word for word): it says where
// it is, goes back or forward when asked, and keeps its steps itself, so none is one of the app's.
export const RELAY_SCRIPT = `<script>(()=>{
let KEY="vocorum/site-steps";const doc=Math.random(),put=History.prototype.replaceState;
for(let w=window;w!==w.parent;w=w.parent){try{if(w.parent.location.origin!==location.origin)break}catch{break}for(let i=0;i<w.parent.length;i++)if(w.parent[i]===w)KEY+="/"+i}
const tell=()=>{try{parent.postMessage({type:"vocorum/site-location",href:location.href},"*")}catch{}save()};
let steps=[{url:location.href,state:history.state,doc}],at=0;
const keep=(going)=>{try{sessionStorage.setItem(KEY,JSON.stringify({steps,at,going}))}catch{}};
try{const was=JSON.parse(sessionStorage.getItem(KEY)),here=was&&was.steps[was.at];
const sent=here&&!was.going&&here.url!==location.href&&was.left>performance.timeOrigin;
if(sent)was.steps.splice(++was.at,was.steps.length,{});
if(here&&(sent||was.going||here.url===location.href)){steps=was.steps;at=was.at;Object.assign(steps[at],{url:location.href,doc});if(!sent&&here.state!=null)put.call(history,here.state,"")}}catch{}
keep();
const write=(state,url)=>{put.call(history,state,"",url);return{state,url:location.href,doc}};
const add=(step,going)=>{Object.assign(steps[at],{x:scrollX,y:scrollY});steps.splice(++at,steps.length,step);keep(going)};
const follow=(url)=>{if(url===location.href)return location.replace(url);const same=url.includes("#")&&url.split("#")[0]===location.href.split("#")[0];
if(!same){add({url,state:null},true);return location.replace(url)}
add({url,state:null,doc});location.replace(url);tell()};
history.pushState=(state,_,url)=>{add(write(state,url));tell()};
history.replaceState=(state,_,url)=>{steps[at]=write(state,url);keep();tell()};
history.go=(by)=>{by=Math.trunc(by)||0;if(!by)return location.reload();setTimeout(()=>{const to=steps[at+by],from=location.href;if(!to)return;
Object.assign(steps[at],{x:scrollX,y:scrollY});at+=by;if(to.doc!==doc){keep(true);return location.replace(to.url)}
write(to.state,to.url);keep();dispatchEvent(new PopStateEvent("popstate",{state:to.state}));
if(from.split("#")[1]!==to.url.split("#")[1])dispatchEvent(new HashChangeEvent("hashchange",{oldURL:from,newURL:to.url}));
scrollTo({left:to.x||0,top:to.y||0,behavior:"instant"})})};
history.back=()=>history.go(-1);history.forward=()=>history.go(1);
const ours=(url)=>{try{return new URL(url).origin===location.origin}catch{return false}};
if(window.navigation)navigation.addEventListener("navigate",(e)=>{if(e.navigationType!=="push"||!e.cancelable||e.formData||e.downloadRequest!=null||!ours(e.destination.url))return;
e.preventDefault();const{url}=e.destination;setTimeout(()=>follow(url))}),navigation.addEventListener("navigatesuccess",()=>{steps[at].url=location.href;keep();tell()});
else addEventListener("click",(e)=>{const a=e.composedPath().find((el)=>el instanceof HTMLAnchorElement||el instanceof HTMLAreaElement);
if(!a||!a.href||e.defaultPrevented||e.button||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||a.hasAttribute("download")||!/^(_self)?$/i.test(a.target)||!ours(a.href))return;e.preventDefault();follow(a.href)});
const HERE=/^(javascript|blob|data|about):/i,shown=parent===top;
addEventListener("click",(e)=>{const a=e.composedPath().find((el)=>el instanceof HTMLAnchorElement||el instanceof HTMLAreaElement);if(!shown||!a||!a.href||e.defaultPrevented||e.button||!/^(_self|_top|_parent)?$/i.test(a.target)||ours(a.href)||HERE.test(a.href))return;
const{target,rel}=a;a.target="_blank";a.rel="noopener "+rel;setTimeout(()=>{a.target=target;a.rel=rel})});
if(window.navigation)navigation.addEventListener("navigate",(e)=>{const{url}=e.destination;if(!shown||!e.cancelable||e.formData||!/^https?:/i.test(url)||ours(url)||!navigator.userActivation?.isActive)return;const w=open(url,"_blank");if(!w&&!window.chrome)return;e.preventDefault();try{w.opener=null}catch{}});
for(const k of["beforeunload","pagehide"])addEventListener(k,()=>{parent.postMessage({type:"vocorum/site-left"},"*")});
addEventListener("pagehide",()=>{try{sessionStorage.setItem(KEY,JSON.stringify({...JSON.parse(sessionStorage.getItem(KEY)),left:Date.now()}))}catch{}});
const PLACE="vocorum/site-place",SEAL="AES-GCM",SECRET=/pass|pwd|secret|token|otp|one-time|(^|[^a-z])pin([^a-z]|$)|cc-|card|cvc|cvv|iban|security|seed|phrase|mnemonic|recovery|private|key(?!word|board)|code/i;
let seal,timer,going,last,rest=[],from;const typed=new Map,before=new WeakMap,hidden=new WeakSet,scrolled=new Set;
const field=(el)=>el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement||el instanceof HTMLSelectElement;
const tick=(el)=>el.type==="checkbox"||el.type==="radio",picks=(el)=>tick(el)||el.options||el.type==="range"||el.type==="color",sends=(el)=>[...el.form?.elements||[]].some((b)=>b.type==="submit"),now=(el)=>tick(el)?el.checked:el.value;
const first=(el)=>tick(el)?el.defaultChecked:el.options?([...el.options].find((o)=>o.defaultSelected)||el.options[0]||{value:""}).value:el.defaultValue;
const hides=(el)=>{if(["password","file","hidden"].includes(el.type)||SECRET.test([el.name,el.id,el.autocomplete,el.placeholder,el.getAttribute("aria-label"),...[...el.labels||[]].map((l)=>l.textContent)].join(" ")))hidden.add(el);return hidden.has(el)};
const way=(el)=>{const to=[];for(;el.parentElement;el=el.parentElement){const id=el.id&&"#"+CSS.escape(el.id);if(id&&document.querySelectorAll(id).length===1){to.unshift(id);break}to.unshift(el.localName+":nth-child("+([...el.parentElement.children].indexOf(el)+1)+")")}return to.join(">")||":root"};
const place=()=>({href:location.href,scrolls:[[":root",scrollX,scrollY],...[...scrolled].filter((el)=>el.isConnected&&(el.scrollTop||el.scrollLeft)).map((el)=>[way(el),el.scrollLeft,el.scrollTop])],
fields:[...typed].filter(([el,was])=>el.isConnected&&!hides(el)&&now(el)!==was).map(([el,was])=>[way(el),el.type+"/"+el.name,was,now(el)]).concat(location.href===from?rest.filter(([to])=>![...typed.keys()].includes(document.querySelector(to))):[])});
const save=()=>{if(!seal||going||timer)return;timer=setTimeout(async()=>{timer=0;try{const all=place(),iv=crypto.getRandomValues(new Uint8Array(12));let text=JSON.stringify(all);
if(text.length>2e5)text=JSON.stringify({...all,fields:[]});if(text===last)return;last=text;
const sealed=new Uint8Array(await crypto.subtle.encrypt({name:SEAL,iv},seal,new TextEncoder().encode(text)));sessionStorage.setItem(PLACE,btoa(Array.from([...iv,...sealed],(b)=>String.fromCharCode(b)).join("")))}catch{}},250)};
setInterval(()=>{if(typed.size)save()},500);
const sent=(how)=>{if(!/^(get|head|options)$/i.test(how||"get")){typed.clear();save()}},wrap=(of,name,first)=>{const was=of?.[name];if(was)of[name]=function(...all){try{first(this,all)}catch{}return was.apply(this,all)}},asks=new WeakMap;
wrap(window,"fetch",(_,[to,how])=>sent(how?.method||to?.method));wrap(Navigator.prototype,"sendBeacon",()=>sent("post"));
wrap(XMLHttpRequest.prototype,"open",(ask,[how])=>asks.set(ask,how));wrap(XMLHttpRequest.prototype,"send",(ask)=>sent(asks.get(ask)));
const kept=async()=>{const all=Uint8Array.from(atob(sessionStorage.getItem(PLACE)),(c)=>c.charCodeAt(0));return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:SEAL,iv:all.slice(0,12)},seal,all.slice(12))))};
const fill=(el,to)=>{if(tick(el))return el.click();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,to);el.dispatchEvent(new Event("input",{bubbles:true}));if(el.options)el.dispatchEvent(new Event("change",{bubbles:true}))};
const come=({href,scrolls,fields})=>new Promise((done)=>{from=href;rest=fields;const began=performance.now(),his=["pointerdown","wheel","keydown","touchstart"];let quiet=began,held=0,met=0,moved=began,over;
const end=()=>{over=true;watch.disconnect();for(const k of his)removeEventListener(k,end,true);done()};
const watch=new MutationObserver(()=>{quiet=performance.now()});watch.observe(document,{childList:true,subtree:true});for(const k of his)addEventListener(k,end,true);
const look=()=>{if(over)return;const at=performance.now();const late=at-began>4000;if(late)done();
if(location.href===href&&document.readyState!=="loading"){if(at-quiet>500||late)rest=rest.filter(([to,kind,was,value])=>{const el=document.querySelector(to);if(!el)return true;
if(field(el)&&el.type+"/"+el.name===kind&&!hides(el)&&!el.disabled&&!el.readOnly&&now(el)===was){typed.set(el,was);fill(el,value)}return false});
let there=!rest.length;for(const[to,x,y]of scrolls){const el=to===":root"?document.scrollingElement:document.querySelector(to);if(el&&to!==":root")scrolled.add(el);
if(el&&(Math.abs(el.scrollTop-y)>1||Math.abs(el.scrollLeft-x)>1)){moved=at;el.scrollTo({left:x,top:y,behavior:"instant"})}if(!el||Math.abs(el.scrollTop-y)>1)there=false}
held=there?held+1:0;if(held>2){met||=at;done();if(at-moved>600||at-met>3000)return end()}}if(!held&&document.readyState==="complete"&&at-quiet>1000){if(!rest.length)return end();done()}if(at-began>20000)return end();requestAnimationFrame(look)};look()});
addEventListener("focusin",({target:el})=>{if(field(el)){hides(el);if(!before.has(el))before.set(el,now(el))}},true);
for(const k of["input","change"])addEventListener(k,({target:el,isTrusted})=>{if(!isTrusted||!field(el)||(picks(el)?!sends(el)||el.options&&el.multiple:k==="change"))return;rest=rest.filter(([to])=>document.querySelector(to)!==el);if(!typed.has(el))typed.set(el,!tick(el)&&before.has(el)?before.get(el):first(el));save()},true);
addEventListener("scroll",({target:el})=>{if(el instanceof Element)scrolled.add(el);save()},{capture:true,passive:true});
const keepAt=async({key,back})=>{going=true;try{seal=await crypto.subtle.importKey("raw",key,SEAL,false,["encrypt","decrypt"]);if(back)await come(await kept());else sessionStorage.removeItem(PLACE)}catch{}
going=false;if(back)parent.postMessage({type:"vocorum/site-back"},"*");save()};
let high=innerHeight;addEventListener("resize",()=>{const was=high,el=document.activeElement;high=innerHeight;if(high>=was||!el||!(field(el)||el.isContentEditable))return;const{top,bottom}=el.getBoundingClientRect();if(bottom>0&&top<was)el.scrollIntoView({block:"nearest"})});
addEventListener("load",tell);addEventListener("popstate",tell);addEventListener("hashchange",tell);
addEventListener("message",(e)=>{if(e.source!==parent||!e.data)return;if(e.data.type==="vocorum/site-history")history.go(e.data.go);if(e.data.type==="vocorum/site-keep"&&!seal)keepAt(e.data)});
if(parent!==window)parent.postMessage({type:"vocorum/site-ready"},"*")
})()</script>`
