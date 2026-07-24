#!/usr/bin/env node
"use strict";
/* ============================================================================
   Codemap — turn any repository into an explorable map.

   Scans a codebase, builds the import/dependency graph, weighs each file by
   size and git churn, lays it out deterministically, and emits ONE
   self-contained HTML file you can open, pan/zoom, search, and share.

   Zero dependencies — Node built-ins only.  Usage:
       node codemap.js [path] [-o out.html] [--open]
   ========================================================================== */
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

/* ---------- config ---------- */
const IGNORE_DIRS = new Set(["node_modules",".git",".hg",".svn","dist","build","out",".next",".nuxt","vendor","target","__pycache__",".venv","venv",".cache","coverage",".idea",".vscode","bower_components",".pytest_cache",".mypy_cache"]);
const LANG = {
  ".js":"JavaScript",".mjs":"JavaScript",".cjs":"JavaScript",".jsx":"JavaScript",
  ".ts":"TypeScript",".tsx":"TypeScript",".vue":"Vue",".svelte":"Svelte",
  ".py":"Python",".go":"Go",".rs":"Rust",".rb":"Ruby",".php":"PHP",
  ".java":"Java",".kt":"Kotlin",".c":"C",".h":"C",".cc":"C++",".cpp":"C++",".hpp":"C++",
  ".cs":"C#",".swift":"Swift",".scala":"Scala",".css":"CSS",".scss":"CSS",".sass":"CSS",
  ".html":"HTML",".json":"JSON",".sh":"Shell",".yml":"YAML",".yaml":"YAML",".md":"Markdown",
};
const MAX_FILE_BYTES = 2_000_000;
const MAX_NODES = 1500;

/* ---------- args ---------- */
const argv = process.argv.slice(2);
let root = ".", out = "codemap.html", doOpen = false;
for (let i=0;i<argv.length;i++){
  const a = argv[i];
  if (a==="-o"||a==="--out") out = argv[++i];
  else if (a==="--open") doOpen = true;
  else if (a==="-h"||a==="--help"){ console.log("Usage: node codemap.js [path] [-o out.html] [--open]"); process.exit(0); }
  else root = a;
}
root = path.resolve(root);
if (!fs.existsSync(root)){ console.error("Path not found:", root); process.exit(1); }

/* ---------- walk ---------- */
function walk(dir, acc){
  let ents; try { ents = fs.readdirSync(dir,{withFileTypes:true}); } catch { return acc; }
  for (const e of ents){
    if (e.name.startsWith(".") && e.name!==".") { if (IGNORE_DIRS.has(e.name)) continue; }
    const full = path.join(dir, e.name);
    if (e.isDirectory()){ if (IGNORE_DIRS.has(e.name)) continue; walk(full, acc); }
    else if (e.isFile()){
      const ext = path.extname(e.name).toLowerCase();
      if (!LANG[ext]) continue;
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (st.size > MAX_FILE_BYTES) continue;
      acc.push(full);
    }
  }
  return acc;
}
const files = walk(root, []).sort();
if (!files.length){ console.error("No source files found under", root); process.exit(1); }

/* ---------- read + count ---------- */
const rel = f => path.relative(root, f).split(path.sep).join("/");
const byRel = new Map();          // rel path -> node
const contents = new Map();       // abs -> text
for (const f of files){
  let txt=""; try { txt = fs.readFileSync(f,"utf8"); } catch { continue; }
  contents.set(f, txt);
  const r = rel(f);
  const ext = path.extname(f).toLowerCase();
  const loc = txt.length ? txt.split("\n").length : 0;
  const dir = r.includes("/") ? r.split("/")[0] : "·root";
  byRel.set(r, { id:r, path:r, lang:LANG[ext]||"Other", dir, loc, ext, churn:0, deg:0, ext_deps:0 });
}

/* ---------- git churn (optional) ---------- */
try {
  const log = cp.execSync("git -C "+JSON.stringify(root)+" log --format= --name-only --no-renames",
    { encoding:"utf8", stdio:["ignore","pipe","ignore"], maxBuffer:64*1024*1024 });
  for (const line of log.split("\n")){
    const p = line.trim(); if (!p) continue;
    const n = byRel.get(p); if (n) n.churn++;
  }
} catch { /* not a git repo — churn stays 0 */ }

/* ---------- import parsing ---------- */
function specifiers(txt, lang){
  const out = [];
  const push = m => { if (m) out.push(m); };
  if (lang==="JavaScript"||lang==="TypeScript"||lang==="Vue"||lang==="Svelte"){
    for (const m of txt.matchAll(/\bimport\s+(?:[\s\S]*?\bfrom\s*)?["']([^"']+)["']/g)) push(m[1]);
    for (const m of txt.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) push(m[1]);
    for (const m of txt.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) push(m[1]);
    for (const m of txt.matchAll(/\bexport\s+(?:\*|\{[\s\S]*?\})\s+from\s*["']([^"']+)["']/g)) push(m[1]);
  } else if (lang==="Python"){
    for (const m of txt.matchAll(/^\s*from\s+(\.[\w.]*|[\w.]+)\s+import\b/gm)) push(m[1]);
    for (const m of txt.matchAll(/^\s*import\s+([\w.]+)/gm)) push(m[1]);
  } else if (lang==="CSS"){
    for (const m of txt.matchAll(/@import\s+(?:url\()?["']([^"']+)["']/g)) push(m[1]);
  } else if (lang==="Go"){
    for (const m of txt.matchAll(/"([^"]+)"/g)) if (m[1].includes("/")) push(m[1]);
  }
  return out;
}
/* resolve a specifier to an internal file id, or null if external */
const EXT_ORDER = ["",".ts",".tsx",".js",".jsx",".mjs",".cjs",".vue",".svelte",".py",".css",".scss"];
function tryIds(base){
  for (const e of EXT_ORDER){ const id=(base+e).replace(/\\/g,"/"); if (byRel.has(id)) return id; }
  for (const e of EXT_ORDER){ const id=(base+"/index"+e).replace(/\\/g,"/"); if (e && byRel.has(id)) return id; }
  for (const e of EXT_ORDER){ const id=(base+"/__init__"+e).replace(/\\/g,"/"); if (e===".py"||e==="") { const c=(base+"/__init__.py"); if (byRel.has(c)) return c; } }
  return null;
}
function resolve(fromId, spec, lang){
  const fromDir = fromId.includes("/") ? fromId.slice(0, fromId.lastIndexOf("/")) : "";
  if (lang==="Python"){
    if (spec.startsWith(".")){
      let up = 0; while (spec[up]===".") up++;
      let d = fromDir.split("/").filter(Boolean);
      d = d.slice(0, d.length-(up-1));
      const tail = spec.slice(up).replace(/\./g,"/");
      return tryIds([...d, tail].filter(Boolean).join("/"));
    }
    return tryIds(spec.replace(/\./g,"/")); // absolute-ish: pkg/mod
  }
  // JS/CSS/Vue/etc: only relative paths map to internal files
  if (spec.startsWith(".")){
    const joined = path.posix.normalize((fromDir?fromDir+"/":"")+spec).replace(/\/$/,"");
    return tryIds(joined);
  }
  return null; // bare specifier => external dependency
}

/* ---------- build edges ---------- */
const edgeSet = new Set();
const edges = [];
for (const [r,node] of byRel){
  const abs = path.join(root, r);
  const txt = contents.get(abs) || "";
  for (const spec of specifiers(txt, node.lang)){
    const target = resolve(r, spec, node.lang);
    if (target && target!==r){
      const key = r+"→"+target;
      if (!edgeSet.has(key)){ edgeSet.add(key); edges.push({s:r,t:target}); byRel.get(target).deg++; node.deg++; }
    } else if (!target){
      node.ext_deps++;
    }
  }
}

/* ---------- select nodes (cap for huge repos, never silently) ---------- */
let nodes = [...byRel.values()];
let truncated = 0;
if (nodes.length > MAX_NODES){
  nodes.sort((a,b)=> (b.loc+b.churn*40+b.deg*30) - (a.loc+a.churn*40+a.deg*30));
  truncated = nodes.length - MAX_NODES;
  nodes = nodes.slice(0, MAX_NODES);
}
const keep = new Set(nodes.map(n=>n.id));
const shownEdges = edges.filter(e=>keep.has(e.s)&&keep.has(e.t));

/* ---------- deterministic force-directed layout ---------- */
function mulberry32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a); t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }
function layout(nodes, edges){
  const n = nodes.length, rnd = mulberry32(0x1a2b3c);
  const W = 1000 + n*4, H = 1000 + n*4, area = W*H;
  const k = 0.85*Math.sqrt(area/Math.max(1,n));
  const idx = new Map(nodes.map((nd,i)=>[nd.id,i]));
  const P = nodes.map(()=>{ const a=rnd()*Math.PI*2, r=rnd()*W*0.4; return {x:Math.cos(a)*r,y:Math.sin(a)*r,dx:0,dy:0}; });
  const E = edges.map(e=>[idx.get(e.s),idx.get(e.t)]);
  const iters = Math.max(120, Math.min(500, 8000/Math.sqrt(n+1)|0));
  let temp = W*0.1;
  for (let it=0; it<iters; it++){
    for (let i=0;i<n;i++){ P[i].dx=0; P[i].dy=0; }
    // repulsion (O(n^2); fine for n<=1500)
    for (let i=0;i<n;i++){
      for (let j=i+1;j<n;j++){
        let dx=P[i].x-P[j].x, dy=P[i].y-P[j].y; let d=Math.hypot(dx,dy)||0.01;
        const f=(k*k)/d; const ux=dx/d, uy=dy/d;
        P[i].dx+=ux*f; P[i].dy+=uy*f; P[j].dx-=ux*f; P[j].dy-=uy*f;
      }
    }
    // attraction along edges
    for (const [a,b] of E){
      let dx=P[a].x-P[b].x, dy=P[a].y-P[b].y; let d=Math.hypot(dx,dy)||0.01;
      const f=(d*d)/k; const ux=dx/d, uy=dy/d;
      P[a].dx-=ux*f; P[a].dy-=uy*f; P[b].dx+=ux*f; P[b].dy+=uy*f;
    }
    // gravity toward center + integrate with cooling
    for (let i=0;i<n;i++){
      P[i].dx -= P[i].x*0.012; P[i].dy -= P[i].y*0.012;
      let dl=Math.hypot(P[i].dx,P[i].dy)||0.01;
      const step=Math.min(dl,temp);
      P[i].x += (P[i].dx/dl)*step; P[i].y += (P[i].dy/dl)*step;
    }
    temp *= 0.985;
  }
  nodes.forEach((nd,i)=>{ nd.x=Math.round(P[i].x*10)/10; nd.y=Math.round(P[i].y*10)/10; });
}
layout(nodes, shownEdges);

/* radius by size, assign compact ids for smaller payload */
const maxLoc = Math.max(1, ...nodes.map(n=>n.loc));
nodes.forEach(n=>{ n.r = Math.round((6 + 22*Math.sqrt(n.loc/maxLoc))*10)/10; });

/* ---------- emit ---------- */
const totalLoc = nodes.reduce((a,n)=>a+n.loc,0);
const langCount = {}; nodes.forEach(n=> langCount[n.lang]=(langCount[n.lang]||0)+1);
const data = {
  meta: { root: path.basename(root), files: nodes.length, edges: shownEdges.length, loc: totalLoc, truncated, generated: new Date().toISOString().slice(0,10) },
  nodes: nodes.map(n=>({ id:n.id, dir:n.dir, lang:n.lang, loc:n.loc, churn:n.churn, deg:n.deg, ext:n.ext_deps, x:n.x, y:n.y, r:n.r })),
  edges: shownEdges.map(e=>[e.s, e.t]),
};

const htmlOut = HTML(data);
fs.writeFileSync(out, htmlOut);
console.log(`Codemap: ${data.meta.files} files, ${data.meta.edges} links, ${data.meta.loc.toLocaleString()} lines${truncated?` (${truncated} smaller files omitted)`:""}`);
console.log(`→ ${path.resolve(out)}`);
if (doOpen){ const cmd = process.platform==="darwin"?"open":process.platform==="win32"?"start":"xdg-open"; try{ cp.exec(`${cmd} ${JSON.stringify(out)}`); }catch{} }

/* ---------- the self-contained viewer ---------- */
function HTML(data){
return `<!doctype html><html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Codemap — ${esc(data.meta.root)}</title>
<style>
:root{--bg:#0b0c10;--panel:#14161c;--line:#23262f;--text:#e7e9ee;--muted:#9aa0ad;--accent:#7c9cff}
@media(prefers-color-scheme:light){:root{--bg:#fbfbfa;--panel:#fff;--line:#e8e8e4;--text:#1a1a19;--muted:#71717a;--accent:#4f46e5}}
*{box-sizing:border-box}html,body{margin:0;height:100%;overflow:hidden;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}
#c{position:fixed;inset:0;cursor:grab}#c:active{cursor:grabbing}
.side{position:fixed;top:0;left:0;bottom:0;width:272px;background:color-mix(in srgb,var(--panel) 88%,transparent);backdrop-filter:blur(10px);border-right:1px solid var(--line);padding:18px 16px;overflow-y:auto;z-index:5}
.side h1{font-size:17px;margin:0 0 2px;letter-spacing:-.02em;display:flex;align-items:center;gap:8px}
.side h1 .m{width:21px;height:21px;border-radius:6px;background:var(--accent);color:#0b0c10;display:grid;place-items:center;font-size:12px;font-weight:800}
.sub{color:var(--muted);font-size:12px;margin-bottom:14px}
.stat{display:flex;gap:10px;margin:12px 0 6px}
.stat div{flex:1;background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:9px 10px}
.stat b{display:block;font-size:17px;font-variant-numeric:tabular-nums;letter-spacing:-.01em}.stat span{color:var(--muted);font-size:10.5px;text-transform:uppercase;letter-spacing:.04em}
input[type=search]{width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text);font-size:13px;margin:12px 0}
input[type=search]:focus{outline:2px solid color-mix(in srgb,var(--accent) 40%,transparent);border-color:var(--accent)}
.lbl{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:14px 0 7px;font-weight:600;display:flex;justify-content:space-between}
.seg{display:flex;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:2px;margin-bottom:6px}
.seg button{flex:1;border:0;background:transparent;color:var(--muted);padding:6px;border-radius:6px;font-size:12px;cursor:pointer;transition:.12s}
.seg button[aria-pressed=true]{background:var(--panel);color:var(--text);box-shadow:0 1px 2px rgba(0,0,0,.25)}
.seg button[disabled]{opacity:.35;cursor:not-allowed}
.leg{display:flex;flex-direction:column;gap:2px;max-height:200px;overflow:auto}
.leg .row{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:6px;cursor:pointer;font-size:12.5px}
.leg .row:hover{background:var(--bg)}.leg .row.off{opacity:.35}
.leg .dot{width:10px;height:10px;border-radius:3px;flex:none}.leg .n{color:var(--muted);font-variant-numeric:tabular-nums;margin-left:auto;font-size:11px}
.tip{position:fixed;pointer-events:none;background:var(--panel);border:1px solid var(--line);border-radius:9px;padding:9px 11px;font-size:12px;z-index:10;max-width:280px;box-shadow:0 8px 30px -12px rgba(0,0,0,.6);opacity:0;transition:opacity .1s}
.tip .p{font-weight:600;word-break:break-all;margin-bottom:4px}.tip .kv{color:var(--muted);font-size:11.5px}
#mini{position:fixed;right:14px;bottom:14px;width:172px;height:118px;background:color-mix(in srgb,var(--panel) 82%,transparent);border:1px solid var(--line);border-radius:9px;z-index:6;cursor:crosshair;backdrop-filter:blur(8px)}
.kbd{font:11px ui-monospace,Menlo,monospace;background:var(--bg);border:1px solid var(--line);border-radius:4px;padding:0 5px;color:var(--muted)}
.foot{margin-top:16px;color:var(--muted);font-size:11px;border-top:1px solid var(--line);padding-top:12px;line-height:1.7}
a{color:var(--accent)}
@media(max-width:640px){.side{width:100%;height:46%;bottom:auto;border-right:0;border-bottom:1px solid var(--line)}#c{top:46%}#mini{display:none}}
</style></head><body>
<canvas id="c"></canvas>
<canvas id="mini" width="344" height="236"></canvas>
<div class="side">
  <h1><span class="m">◍</span> Codemap</h1>
  <div class="sub">${esc(data.meta.root)} · ${data.meta.generated}</div>
  <div class="stat"><div><b>${data.meta.files}</b><span>files</span></div><div><b>${data.meta.edges}</b><span>links</span></div><div><b>${kfmt(data.meta.loc)}</b><span>lines</span></div></div>
  <input id="q" type="search" placeholder="Search files…   ( / )" />
  <div class="lbl">Color by</div>
  <div class="seg" id="colorby"><button data-m="dir" aria-pressed="true">Directory</button><button data-m="lang" aria-pressed="false">Language</button></div>
  <div class="lbl">Size by</div>
  <div class="seg" id="sizeby"><button data-m="loc" aria-pressed="true">Lines</button><button data-m="churn" aria-pressed="false">Churn 🔥</button></div>
  <div class="lbl" id="leglbl">Directories</div>
  <div class="leg" id="leg"></div>
  <div class="foot">drag pan · scroll zoom · click a file to trace imports<br/><span class="kbd">/</span> search · <span class="kbd">f</span> fit · <span class="kbd">h</span> hotspot · <span class="kbd">esc</span> clear<br/>Made with <a href="https://github.com/zent7x/codemap">Codemap</a>.</div>
</div>
<div class="tip" id="tip"></div>
<script>
const DATA=${JSON.stringify(data)};
const PALETTE=["#7c9cff","#5ec8a8","#f2a15d","#e56b9f","#b98be6","#59b0e6","#d7c04a","#9b8cff","#e0765b","#6dd39a","#c77dff","#4bb3c9","#e8a34b","#8ba0b5","#df6d8e","#63c07a"];
let colorMode="dir", sizeMode="loc", off=new Set(), sel=null, hover=null, query="";
const cv=document.getElementById("c"), ctx=cv.getContext("2d");
const mini=document.getElementById("mini"), mctx=mini.getContext("2d");
const tip=document.getElementById("tip"), qEl=document.getElementById("q");
let T={x:0,y:0,k:1}, DPR=Math.min(2,window.devicePixelRatio||1);
const N=DATA.nodes, idOf=new Map(N.map((n,i)=>[n.id,i]));
const adj=new Map(N.map(n=>[n.id,new Set()]));
for(const [s,t] of DATA.edges){adj.get(s).add(t);adj.get(t).add(s);}
const maxChurn=Math.max(1,...N.map(n=>n.churn||0)), hasChurn=N.some(n=>n.churn>0);
if(!hasChurn) document.querySelector('#sizeby button[data-m=churn]').disabled=true;
function rOf(n){ return sizeMode==="churn" ? 4+22*Math.sqrt((n.churn||0)/maxChurn) : n.r; }
function keyOf(n){return colorMode==="dir"?n.dir:n.lang;}
let colors={};
function buildColors(){const keys=[...new Set(N.map(keyOf))].sort((a,b)=>cnt(b)-cnt(a));colors={};keys.forEach((k,i)=>colors[k]=PALETTE[i%PALETTE.length]);}
function cnt(k){return N.filter(n=>keyOf(n)===k).length;}
function colOf(n){return colors[keyOf(n)]||"#888";}
// world bounds + centroid (for fit, minimap, intro)
const WB={minx:Math.min(...N.map(n=>n.x)),maxx:Math.max(...N.map(n=>n.x)),miny:Math.min(...N.map(n=>n.y)),maxy:Math.max(...N.map(n=>n.y))};
const CX=(WB.minx+WB.maxx)/2, CY=(WB.miny+WB.maxy)/2;
function fit(){const w=cv.width/DPR,h=cv.height/DPR,pad=100;T.k=Math.min((w-pad*2)/((WB.maxx-WB.minx)||1),(h-pad*2)/((WB.maxy-WB.miny)||1));T.k=Math.max(.04,Math.min(2.2,T.k));T.x=w/2-CX*T.k;T.y=h/2-CY*T.k;}
function resize(){cv.width=innerWidth*DPR;cv.height=innerHeight*DPR;ctx.setTransform(DPR,0,0,DPR,0,0);}
// intro bloom
const reduce=matchMedia("(prefers-reduced-motion:reduce)").matches;
let anim=reduce?1:0, t0=null;
function intro(ts){if(t0===null)t0=ts;const p=Math.min(1,(ts-t0)/850);anim=1-Math.pow(1-p,3);draw();if(p<1)requestAnimationFrame(intro);}
function ax(n){return CX+(n.x-CX)*anim;} function ay(n){return CY+(n.y-CY)*anim;}
function draw(){
  const w=cv.width/DPR,h=cv.height/DPR;ctx.clearRect(0,0,w,h);
  const txt=getComputedStyle(document.body).color;
  const dim=n=> off.has(keyOf(n)) || (query && !n.id.toLowerCase().includes(query)) || (sel && sel!==n.id && !adj.get(sel).has(n.id));
  ctx.lineWidth=Math.max(.4,.7*T.k);
  for(const [s,t] of DATA.edges){const a=N[idOf.get(s)],b=N[idOf.get(t)];const hot=sel&&(s===sel||t===sel);ctx.strokeStyle=hot?"rgba(124,156,255,.6)":"rgba(140,145,160,"+(sel?.045:.13*anim)+")";ctx.beginPath();ctx.moveTo(ax(a)*T.k+T.x,ay(a)*T.k+T.y);ctx.lineTo(ax(b)*T.k+T.x,ay(b)*T.k+T.y);ctx.stroke();}
  for(const n of N){const x=ax(n)*T.k+T.x,y=ay(n)*T.k+T.y,r=Math.max(1.3,rOf(n)*T.k*(.35+.65*anim));const d=dim(n);const isHi=(sel===n.id||hover===n.id)&&!d;
    ctx.globalAlpha=d?.14:anim;
    if(isHi){ctx.shadowColor=colOf(n);ctx.shadowBlur=16;}
    ctx.fillStyle=colOf(n);ctx.beginPath();ctx.arc(x,y,r,0,7);ctx.fill();ctx.shadowBlur=0;
    if(isHi){ctx.globalAlpha=1;ctx.lineWidth=2;ctx.strokeStyle=txt;ctx.stroke();}
    if(!d && r>10 && anim>.9){ctx.globalAlpha=.92;ctx.fillStyle=txt;ctx.font="600 "+Math.min(13,r*.7)+"px -apple-system,sans-serif";ctx.textAlign="center";ctx.fillText(n.id.split("/").pop(), x, y-r-3);}
  }
  ctx.globalAlpha=1;
  drawMini(w,h);
}
function drawMini(w,h){
  const mw=mini.width,mh=mini.height,pad=10;
  mctx.clearRect(0,0,mw,mh);
  const sc=Math.min((mw-pad*2)/((WB.maxx-WB.minx)||1),(mh-pad*2)/((WB.maxy-WB.miny)||1));
  const ox=mw/2-CX*sc, oy=mh/2-CY*sc;
  for(const n of N){if(dimFor(n))continue;mctx.fillStyle=colOf(n);mctx.globalAlpha=.9;mctx.beginPath();mctx.arc(n.x*sc+ox,n.y*sc+oy,Math.max(1,rOf(n)*sc*.5),0,7);mctx.fill();}
  mctx.globalAlpha=1;
  // viewport rect
  const wx0=(-T.x)/T.k, wy0=(-T.y)/T.k, wx1=(w-T.x)/T.k, wy1=(h-T.y)/T.k;
  mctx.strokeStyle=getComputedStyle(document.body).getPropertyValue('--accent')||"#7c9cff";mctx.lineWidth=1.4;
  mctx.strokeRect(wx0*sc+ox, wy0*sc+oy, (wx1-wx0)*sc, (wy1-wy0)*sc);
  mini._sc=sc; mini._ox=ox; mini._oy=oy;
}
function dimFor(n){return off.has(keyOf(n))||(query&&!n.id.toLowerCase().includes(query));}
function screenToNode(mx,my){let best=null,bd=1e9;for(const n of N){const x=ax(n)*T.k+T.x,y=ay(n)*T.k+T.y,r=Math.max(4,rOf(n)*T.k);const dd=(mx-x)**2+(my-y)**2;if(dd<r*r&&dd<bd){bd=dd;best=n;}}return best;}
// interaction
let drag=null;
cv.addEventListener("mousedown",e=>{drag={x:e.clientX,y:e.clientY,ox:T.x,oy:T.y,moved:false};});
addEventListener("mousemove",e=>{
  if(drag){T.x=drag.ox+(e.clientX-drag.x);T.y=drag.oy+(e.clientY-drag.y);if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>3)drag.moved=true;draw();return;}
  const n=screenToNode(e.clientX,e.clientY);hover=n?n.id:null;cv.style.cursor=n?"pointer":"grab";
  if(n){tip.style.opacity=1;tip.style.left=Math.min(e.clientX+14,innerWidth-290)+"px";tip.style.top=(e.clientY+14)+"px";tip.innerHTML='<div class="p">'+n.id+'</div><div class="kv">'+n.lang+' · '+n.loc+' lines · '+n.deg+' links'+(n.churn?' · '+n.churn+' commits':'')+(n.ext?' · '+n.ext+' ext deps':'')+'</div>';draw();}
  else {tip.style.opacity=0; if(hover!==null){}}
});
addEventListener("mouseup",e=>{if(drag&&!drag.moved){const n=screenToNode(e.clientX,e.clientY);sel=(n&&sel!==n.id)?n.id:null;draw();}drag=null;});
cv.addEventListener("wheel",e=>{e.preventDefault();const s=Math.exp(-e.deltaY*0.0016);T.x=e.clientX-(e.clientX-T.x)*s;T.y=e.clientY-(e.clientY-T.y)*s;T.k*=s;draw();},{passive:false});
// minimap navigation
function miniNav(e){const rect=mini.getBoundingClientRect();const mx=(e.clientX-rect.left)/rect.width*mini.width, my=(e.clientY-rect.top)/rect.height*mini.height;const wx=(mx-mini._ox)/mini._sc, wy=(my-mini._oy)/mini._sc;const w=cv.width/DPR,h=cv.height/DPR;T.x=w/2-wx*T.k;T.y=h/2-wy*T.k;draw();}
mini.addEventListener("mousedown",e=>{e.stopPropagation();miniNav(e);const mv=ev=>miniNav(ev),up=()=>{removeEventListener("mousemove",mv);removeEventListener("mouseup",up);};addEventListener("mousemove",mv);addEventListener("mouseup",up);});
// controls
qEl.addEventListener("input",e=>{query=e.target.value.toLowerCase().trim();draw();});
document.getElementById("colorby").addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;colorMode=b.dataset.m;[...e.currentTarget.children].forEach(x=>x.setAttribute("aria-pressed",x===b));document.getElementById("leglbl").textContent=colorMode==="dir"?"Directories":"Languages";off.clear();buildColors();buildLegend();draw();});
function setSize(m){if(m==="churn"&&!hasChurn)return;sizeMode=m;[...document.getElementById("sizeby").children].forEach(x=>x.setAttribute("aria-pressed",x.dataset.m===m));draw();}
document.getElementById("sizeby").addEventListener("click",e=>{const b=e.target.closest("button");if(b&&!b.disabled)setSize(b.dataset.m);});
function buildLegend(){const leg=document.getElementById("leg");const keys=[...new Set(N.map(keyOf))].sort((a,b)=>cnt(b)-cnt(a));leg.innerHTML="";for(const k of keys){const row=document.createElement("div");row.className="row"+(off.has(k)?" off":"");row.innerHTML='<span class="dot" style="background:'+(colors[k]||"#888")+'"></span>'+k+'<span class="n">'+cnt(k)+'</span>';row.onclick=()=>{off.has(k)?off.delete(k):off.add(k);buildLegend();draw();};leg.appendChild(row);}}
addEventListener("keydown",e=>{if(e.target===qEl){if(e.key==="Escape")qEl.blur();return;}if(e.key==="/"){e.preventDefault();qEl.focus();}else if(e.key==="Escape"){sel=null;draw();}else if(e.key==="f"){fit();draw();}else if(e.key==="h"){setSize(sizeMode==="loc"?"churn":"loc");}});
addEventListener("resize",()=>{resize();draw();});
resize();buildColors();buildLegend();fit();
if(reduce)draw(); else requestAnimationFrame(intro);
</script></body></html>`;
}
function esc(s){return String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));}
function kfmt(n){return n>=1000?(n/1000).toFixed(n>=10000?0:1)+"k":""+n;}
