"use strict";
// 无网络，执行实际前端模块，替换 DOM、时钟以外的外部依赖。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const context = vm.createContext({URLSearchParams, window: {addEventListener() {}}, localStorage: {getItem: () => null}});
for (const name of ["memory", "market"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../app/static", name + ".js"), "utf8"), context);
}
const elements = new Map();
function $(id) {
  if (!elements.has(id)) elements.set(id, {children: [], append() {}, addEventListener() {}, replaceChildren() {}});
  return elements.get(id);
}
function say(id, text) { $(id).textContent = text; }

async function pagination() {
  function node(tag, textContent, className) {
    return {tag, textContent, className, children: [], setAttribute() {},
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; }};
  }
  elements.set("memory-body", node("div"));
  elements.set("memory-view", {showModal() {}, scrollTop: 0});
  elements.set("archive-dialog", {close() {}});
  const older = {before: "2026-12-01", last_id: "a"};
  let requests = 0;
  async function api(url) {
    if (url === "/profile") return {goals: []};
    if (url === "/overview") return null;
    if (url === "/memories/changes") return {items: [{id:"b", status:"pending",
      source_conversation:{title:"计划"}, source_message:{content:"请调整月投入"}}], next: null};
    if (url === "/memories/summaries") return {items: [{id:"a"}], next: older};
    if (url === "/memories/summaries/a/messages") return [{sequence:1, content:"原文"}];
    assert.equal(url, "/memories/summaries?before=2026-12-01&last_id=a");
    if (++requests === 1) throw new Error("临时失败");
    return {items: [{id:"a"}, {id:"b"}], next: null};
  }
  context.grouped = () => "未知";
  context.financialMemory({$, api, node, state: {}, time: () => "", describeOperations: () => "月投入调整", drawSummary() {}});
  await $("show-memories").onclick();
  await new Promise(resolve => setImmediate(resolve));
  const [archives, changes] = $("memory-body").children.filter(n => n.className === "memory-page");
  assert.equal(changes.children[2].hidden, true);
  const change = changes.children[0].children[0];
  assert.equal(change.children[2].textContent, "变更依据 · 用户原文");
  assert.equal(change.children[3].textContent, "请调整月投入");
  const [list, status, button] = archives.children;
  const first = list.children[0];
  first.open = true;
  const source = first.children.at(-1);
  assert(first.children.some(n => n.textContent === 'AI 记忆摘要'));
  assert(!first.children.some(n => n.textContent === '记忆来源 · 用户原文'));
  source.remove = () => {};
  await source.onclick();
  assert.equal(first.children.at(-2).textContent, "记忆来源 · 用户原文");
  $("memory-view").scrollTop = 250;
  await button.onclick();
  assert.match(status.textContent, /临时失败/);
  assert.equal(button.disabled, false);
  await Promise.all([button.onclick(), button.onclick()]);
  assert.equal(requests, 2);
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0], first);
  assert.equal(first.open, true);
  assert.match(first.children.at(-1).textContent, /原文/);
  assert.equal($("memory-view").scrollTop, 250);
  assert.equal(button.hidden, true);
}

async function verify() {
  await pagination();
  let count = 0;
  const api = async (url, method) => {
    if (!method) return {can_archive: true, next_range: {first_sequence: 1, last_sequence: 2}};
    count++;
    throw new Error("模型暂不可用");
  };
  const view = context.financialMemory({$, say, api, state: {conversations: []}});
  await view.leave("a");
  assert.equal(count, 0);
  $("auto-archive").checked = true;
  await Promise.all([view.leave("a"), view.leave("a")]);
  await view.leave("a");
  assert.equal(count, 1);
  assert.match($("auto-status").textContent, /模型暂不可用/);

  for (const [low, high, n] of [[100001000n, 100002000n, 5], [0n, 1n, 2], [42n, 42n, 1],
    [312000000000n, 330000000000n, 5], [85000000000n, 89000000000n, 5], [2350000000n, 2410000000n, 5]]) {
    const labels = context.priceTicks(low, high).map(t => t.label);
    assert.equal(labels.length, n);
    assert.equal(new Set(labels).size, n);
  }
  const market = context.marketExplorer({$, say, models: new Map(), assets: [{}], loadQuote: async () => {}, node: () => ({}),
    api: async () => ({items: [], exact: 2, unavailable: ["fund"]})});
  $("market-query").value = "000001";
  $("market-search").onsubmit({preventDefault() {}});
  await new Promise(resolve => setImmediate(resolve));
  say("market-status", "读取缓存");
  market.restoreNote();
  assert.match($("market-status").textContent, /多项资产.*不完整/);
  $("market-query").value = "";
  $("market-query").onsearch();
  market.restoreNote();
  assert.equal($("market-status").textContent, "");
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
