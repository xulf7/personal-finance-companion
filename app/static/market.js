"use strict";

function marketExplorer({$, api, node, say, time, assets, models, loadQuote, drawMarket}) {
  const demo = assets[0].is_simulated;
  const storage = "pfc.watch." + assets[0].provider_id;
  const dialog = $("market-detail");
  let kind = "", searchId = 0, detailId = 0, current, days, saved = [];
  try {
    const rows = JSON.parse(localStorage.getItem(storage) || "[]");
    if (Array.isArray(rows)) saved = rows.filter(a => a?.provider_id === assets[0].provider_id && a.metrics?.[0]?.metric);
  } catch { /* 禁止本地存储时仍可浏览 */ }
  $("market-mode").textContent = demo ? "模拟目录 · 搜索 DEMO001、黄金或白银。全部为虚构样例。" :
    "AKShare · 沪深 A 股、常用指数、基金净值与上金所日线。首次搜索可能需要加载代码表。";

  let notice = ["", ""];
  function restoreNote() { say("market-status", ...notice); }
  function notify(message, tone = "") {
    notice = [message, tone];
    restoreNote();
  }
  function show(items) {
    models.clear();
    $("market-list").replaceChildren();
    for (const asset of items) {
      const model = {asset, card: node("article", undefined, "card market-card"), sequence: 0, result: null};
      models.set(asset.asset_id, model);
      $("market-list").append(model.card);
    }
  }
  async function search() {
    const ticket = ++searchId;
    const query = $("market-query").value.trim();
    notify("正在查找资产…");
    show([]);
    try {
      let items, note = "";
      if (kind === "saved") {
        items = saved;
        if (!items.length) note = "暂无自选，在走势详情中可以添加。";
      } else if (!kind && !query) items = assets;
      else {
        const result = await api("/market/search", "POST", {query, kind});
        if (ticket !== searchId) return;
        items = result.items;
        if (result.exact > 1) note = "同一标识对应多项资产，请核对类别后选择。";
        else if (result.total > items.length) note = "仅显示前 20 项，请缩小搜索范围。";
        else if (!items.length) note = "没有匹配项，请检查名称、代码或切换类别。";
        if (result.unavailable.length) note += " 部分代码表加载失败，结果可能不完整，请稍后重新搜索。";
      }
      show(items);
      notify(note, note ? "warning" : "");
      await Promise.all([...models.values()].map(m => loadQuote(m)));
    } catch (err) {
      if (ticket === searchId) notify(err.message + " 请重新搜索。", "error");
    }
  }
  function select(next) {
    kind = next;
    for (const b of $("market-types").children) b.setAttribute("aria-pressed", String(b.dataset.kind === kind));
    search();
  }
  $("market-search").onsubmit = e => { e.preventDefault(); select(kind === "saved" ? "" : kind); };
  for (const b of $("market-types").children) b.onclick = () => select(b.dataset.kind);
  $("market-query").onsearch = () => { if (!$("market-query").value) select(""); };

  const starred = () => saved.some(a => a.asset_id === current.asset.asset_id);
  const labelStar = () => { $("market-star").textContent = starred() ? "移出自选" : "加入自选"; };
  $("market-star").onclick = () => {
    const items = starred() ? saved.filter(a => a.asset_id !== current.asset.asset_id) : [...saved, current.asset];
    try {
      localStorage.setItem(storage, JSON.stringify(items));
      saved = items;
      labelStar();
      if (kind === "saved") search();
    } catch { say("series-status", "浏览器无法保存自选，请检查本地存储权限。", "error"); }
  };
  function open(model) {
    current = model;
    $("market-title").textContent = model.asset.display_name;
    labelStar();
    dialog.showModal();
    dialog.scrollTop = 0;
    load(30);
  }
  $("market-close").onclick = () => dialog.close();
  dialog.onclose = () => { ++detailId; };
  $("series-refresh").onclick = () => load(days, true);
  for (const b of $("market-periods").children) b.onclick = () => load(Number(b.dataset.days));

  async function load(period, refresh = false) {
    days = period;
    const ticket = ++detailId;
    const {asset} = current;
    for (const b of $("market-periods").children) b.setAttribute("aria-pressed", String(Number(b.dataset.days) === days));
    $("series-body").replaceChildren();
    $("series-refresh").disabled = true;
    say("series-status", "正在读取历史行情…");
    try {
      const result = await api("/market/history", "POST", {asset_id: asset.asset_id, metric: asset.metrics[0].metric, days, refresh});
      if (ticket !== detailId) return;
      if (!current.refreshing) {
        ++current.sequence;
        current.result = result;
        current.loading = false;
        current.error = "";
        drawMarket(current);
      }
      say("series-status", result.error?.message || "", "warning");
      render(asset, result);
    } catch (err) {
      if (ticket === detailId) say("series-status", err.message + " 请点击刷新行情重试。", "error");
    } finally { if (ticket === detailId) $("series-refresh").disabled = false; }
  }
  function render(asset, result) {
    const body = $("series-body"), h = result.history, row = result.data;
    const source = demo ? "模拟 · 固定虚构样例" : "真实 · AKShare / " + {
      stock:h.count ? "腾讯证券 · 不复权" : "不复权收盘", fund:"天天基金 · 单位净值", index:"新浪财经 · 收盘", commodity:"上海黄金交易所 · 收盘"
    }[asset.asset_type];
    const unit = {price:"CNY/股", nav:"CNY/份", index_level:"点", spot_price:asset.code === "Au99.99" ? "CNY/克" : "CNY/千克"}[asset.metrics[0].metric];
    const cache = {fresh:"缓存有效", stale:"缓存过期 · 旧值", missing:"无缓存"}[result.cache_status];
    body.append(node("p", source + " · " + cache, "meta"));
    if (!h.count) body.append(node("p", "该区间暂无有效数据，请切换区间或刷新行情。", "empty"));
    else {
      const metrics = node("div", undefined, "trend-stats");
      for (const [title, value] of [["最新 · " + unit, grouped(h.last.value)], ["区间涨跌额", h.change == null ? null : grouped(h.change)], ["涨跌幅", h.percent == null ? null : h.percent + "%"]]) {
        const item = node("div");
        item.append(node("small", title), node("b", value || "—"));
        metrics.append(item);
      }
      body.append(metrics, node("p", h.first.date + " 至 " + h.last.date + " · " + h.count + " 个有效数据点", "meta"));
      if (h.count > 1) {
        const chart = node("div", undefined, "trend-plot");
        body.append(chart);
        plot(chart, h.points, unit, node);
      }
      if (h.percent == null) body.append(node("p", h.count < 2 ? "不足两个有效数据点，无法计算区间变化。" : "起点为零，无法计算涨跌幅。", "hint"));
    }
    body.append(node("p", "自然日窗口 " + h.start + " 至 " + h.end + (row ? " · 获取于 " + time(row.fetched_at) : "") +
      "。非实时，按有效首尾值计算，未计分红及费用，不代表实际收益。", "hint"));
  }
  return {show, open, restoreNote};
}

// 金额与涨跌均直接显示后端文本。仅在换算屏幕坐标时使用 Number。
function priceTicks(low, high) {
  const spread = high - low;
  const steps = spread < 4n ? Number(spread) : 4;
  const values = Array.from({length: steps + 1}, (_, i) => high - spread * BigInt(i) / BigInt(steps || 1));
  for (let places = steps ? 2 : 8; places <= 8; places++) {
    const scale = 10n ** BigInt(8 - places);
    const ticks = values.map(value => {
      const digits = String((value + scale / 2n) / scale).padStart(places + 1, "0");
      return {value, label: (digits.slice(0, -places) + "." + digits.slice(-places)).replace(/\.?0+$/, "")};
    });
    if (new Set(ticks.map(t => t.label)).size === ticks.length) return ticks;
  }
}

function plot(host, points, unit, node) {
  const w = Math.max(220, host.clientWidth), h = 195, pad = 10;
  function svg(tag, attrs) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  }
  const canvas = svg("svg", {viewBox:"0 0 " + w + " " + h, role:"img", "aria-label":"历史行情折线图"});
  const dates = points.map(p => Date.parse(p.date));
  const values = points.map(p => BigInt(p.value.replace(".", "")));
  const low = values.reduce((a,b) => a < b ? a : b), high = values.reduce((a,b) => a > b ? a : b);
  const levels = priceTicks(low, high);
  const left = Math.max(48, ...levels.map(t => t.label.length * 7 + 8));
  const xs = dates.map(d => left + (w-left-pad)*(d-dates[0])/(dates.at(-1)-dates[0]));
  const ys = values.map(v => high === low ? h/2 : h-pad-(h-2*pad)*Number(v-low)/Number(high-low));
  for (const {label, value} of levels) {
    const y = high === low ? h/2 : pad + (h-2*pad)*Number(high-value)/Number(high-low);
    const tick = svg("text", {x:0,y:y+4,fill:"#496366","font-size":11});
    tick.textContent = label;
    canvas.append(tick,svg("line",{x1:left,x2:w,y1:y,y2:y,stroke:"#dce9e5","stroke-dasharray":"4 4"}));
  }
  const path = xs.map((x,i) => (i ? "L" : "M") + x + " " + ys[i]).join(" ");
  const guide = svg("line", {y1:0,y2:h,stroke:"#b17b20","stroke-dasharray":"4 3"});
  const dot = svg("circle",{r:5,fill:"#efad44",stroke:"#fff","stroke-width":2});
  canvas.append(svg("path",{d:path+" L"+xs.at(-1)+" "+h+" L"+xs[0]+" "+h+" Z",fill:"#0a947214"}),
    svg("path",{d:path,stroke:"#007c62",fill:"none","stroke-width":2.3,"stroke-linejoin":"round"}),guide,dot);
  const caption = node("output"), range = node("input");
  range.type = "range"; range.min = 0; range.max = points.length-1;
  range.setAttribute("aria-label","逐日查看行情");
  function mark(i) {
    range.value = i;
    guide.setAttribute("x1",xs[i]); guide.setAttribute("x2",xs[i]);
    dot.setAttribute("cx",xs[i]); dot.setAttribute("cy",ys[i]);
    caption.textContent = points[i].date + "   " + grouped(points[i].value) + " " + unit;
    range.setAttribute("aria-valuetext",caption.textContent);
  }
  range.oninput = () => mark(Number(range.value));
  canvas.onpointermove = canvas.onpointerdown = e => {
    const box = canvas.getBoundingClientRect(), x = (e.clientX-box.left)*w/box.width;
    mark(xs.reduce((best,v,i) => Math.abs(v-x)<Math.abs(xs[best]-x) ? i : best,0));
  };
  host.append(caption,canvas,range);
  mark(points.length-1);
}
