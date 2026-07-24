/* Codemap test suite — runs the real CLI on sample-project/ and asserts the
   graph, determinism, and that the emitted HTML loads NO external resources.
   Zero dependencies.  Run with: node test.js */
"use strict";
const cp = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const vm = require("vm");

let pass = 0, fail = 0;
const ok = (name, cond) => { console.log((cond ? "✓" : "✗") + " " + name); cond ? pass++ : fail++; };

const CLI = path.join(__dirname, "codemap.js");
const SRC = path.join(__dirname, "sample-project");
const out = path.join(os.tmpdir(), "codemap-test-" + process.pid + ".html");
const out2 = out + ".2";
const extract = f => JSON.parse(fs.readFileSync(f, "utf8").match(/const DATA=(\{[\s\S]*?\});\nconst PALETTE/)[1]);

/* syntax of the CLI itself */
try { new vm.Script(fs.readFileSync(CLI, "utf8")); ok("codemap.js parses", true); }
catch (e) { ok("codemap.js parses — " + e.message, false); }

/* run it for real */
cp.execSync(`node ${JSON.stringify(CLI)} ${JSON.stringify(SRC)} -o ${JSON.stringify(out)}`, { stdio: "ignore" });
const html = fs.readFileSync(out, "utf8");
const data = extract(out);
const has = (s, t) => data.edges.some(e => e[0] === s && e[1] === t);

/* graph correctness */
ok("scanned all 15 source files", data.meta.files === 15);
ok("built import links", data.meta.edges >= 15);
ok("index.js → app.js (relative JS import)", has("src/index.js", "src/app.js"));
ok("modal.js → button.js (sibling import)", has("src/ui/modal.js", "src/ui/button.js"));
ok("client.js → config.js (../ import)", has("src/api/client.js", "src/config.js"));
ok("home.js → api/client.js (cross-dir)", has("src/pages/home.js", "src/api/client.js"));
ok("main.css → reset.css (@import)", has("styles/main.css", "styles/reset.css"));
ok("python file is a node", data.nodes.some(n => n.id === "scripts/build.py"));
ok("no phantom external edges", !data.edges.some(([, t]) => t === "os" || t.includes("node_modules")));
ok("every node has finite layout coords + radius", data.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y) && n.r > 0));

/* determinism: identical input ⇒ byte-identical layout */
cp.execSync(`node ${JSON.stringify(CLI)} ${JSON.stringify(SRC)} -o ${JSON.stringify(out2)}`, { stdio: "ignore" });
const data2 = extract(out2);
ok("layout is deterministic across runs",
  JSON.stringify(data.nodes.map(n => [n.id, n.x, n.y])) === JSON.stringify(data2.nodes.map(n => [n.id, n.x, n.y])));

/* the emitted viewer must be fully self-contained (offline) */
ok("output has no <script src=…>",  !/<script[^>]+src=/i.test(html));
ok("output has no external <link>", !/<link[^>]+href=/i.test(html));
ok("output makes no fetch()/XHR",   !/\bfetch\s*\(/.test(html) && !/XMLHttpRequest/.test(html));
try { new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]); ok("generated viewer JS is valid", true); }
catch (e) { ok("generated viewer JS is valid — " + e.message, false); }

fs.unlinkSync(out); try { fs.unlinkSync(out2); } catch {}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
