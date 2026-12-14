"use strict";

function financialMemory({$, api, node, say, time, state, drawSummary, describeOperations,
                          loadSession, loadChanges, loadOverview, refresh}) {
  const toggle = $("auto-archive"), key = "pfc.autoArchive";
  const inFlight = new Set(), last = new Map();
  let lastNotice = null;
  try { toggle.checked = localStorage.getItem(key) === "yes"; } catch { toggle.checked = false; }
  toggle.onchange = () => {
    try { localStorage.setItem(key, toggle.checked ? "yes" : "no"); }
    catch { say("archive-result", "设置仅在本页生效。", "warning"); }
  };
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) toggle.checked = event.newValue === "yes";
  });

  // 所有触发都走手动归档相同的范围和租约。失败留给用户明确重试。
  async function leave(id) {
    if (!id || !toggle.checked || state.sending === id || state.archiving === id ||
        inFlight.has(id) || Date.now() - (last.get(id) || 0) < 60000) return;
    inFlight.add(id);
    const url = "/conversations/" + encodeURIComponent(id) + "/archive";
    const title = state.conversations.find(c => c.id === id)?.title || "上次会话";
    try {
      const status = await api(url);
      if (!toggle.checked || !status.can_archive || status.pending || !status.next_range) return;
      last.set(id, Date.now());
      lastNotice = id;
      say("auto-status", title + " 正在归档，新记忆尚未就绪。");
      const result = await api(url, "POST", status.next_range);
      if (result.status !== "succeeded") throw new Error(result.error?.message || "请核对归档状态");
      say("auto-status", title + " 已归档 · 待确认 " + result.candidate_count + " 项", "success");
      refresh();
      if (!$("panel-changes").hidden && !state.changesBusy) loadChanges();
      loadOverview();
    } catch (error) {
      lastNotice = id;
      say("auto-status", title + " · " + error.message + " 请回到该会话，在归档与摘要中核对或重试。", "error");
    } finally {
      inFlight.delete(id);
      if (inFlight.size) say("auto-status", "仍有会话正在归档，新记忆可能不完整。");
      if (state.active === id && !state.sending) loadSession(id, true);
    }
  }

  function ask(goal, scenario) {
    $("tab-chat").click();
    $("new-session").click();
    $("conversation-title").value = goal.name.slice(0, 180) + " · 目标分析";
    state.question = "请根据已确认档案中的「" + goal.name + "」（" + goal.currency + "），" +
      (scenario ? "试算如果每月改存 ____，完成时间会怎样变化？仅讨论假设。" : "分析目标进度、预计完成时间和预算风险。");
  }
  $("create-session").addEventListener("close", () => {
    if (state.question) $("conversation-title").value = "";
    state.question = null;
  });

  function source(summary) {
    const detail = node("details");
    detail.append(node("summary", summary.title + " · #" + summary.first_sequence + "–" + summary.last_sequence),
      node("p", time(summary.created_at) + " 归档", "meta"),
      node("h4", "AI 记忆摘要", "archive-heading"),
      node("p", "对照这段对话，看看 AI 是否记准了你的决定、原因和计划。", "hint"));
    drawSummary(detail, summary.content);
    const button = node("button", "查看本次归档的用户原文", "secondary");
    detail.append(button);
    button.onclick = async () => {
      button.disabled = true;
      try {
        const messages = await api("/memories/summaries/" + encodeURIComponent(summary.id) + "/messages");
        detail.append(node("h4", "记忆来源 · 用户原文", "archive-heading originals"));
        for (const m of messages) {
          detail.append(node("blockquote", "#" + m.sequence + " · " + m.content, "preserve-text"));
        }
        button.remove();
      } catch (error) { button.textContent = error.message + " · 重试"; button.disabled = false; }
    };
    return detail;
  }

  function changeDetail(change) {
    const row = node("details");
    const status = {confirmed:"已应用", rejected:"已拒绝 · 未应用", pending:"待确认 · 未应用"}[change.status];
    row.append(node("summary", status + " · " + change.source_conversation.title),
      node("p", describeOperations(change.display_operations || change.operations, null), "preserve-text"),
      node("h4", "变更依据 · 用户原文", "archive-heading originals"),
      node("blockquote", change.source_message.content, "preserve-text"),
      node("p", change.processed_at ? time(change.processed_at) +
        (change.applied_version != null ? " · 写入 v" + change.applied_version : " · 未写入") :
        "提出于 " + time(change.created_at) + " · 基于 v" + change.base_version, "meta"));
    return row;
  }

  let ticket = 0;
  function historySection(kind, label, render, current) {
    const section = node("section", undefined, "memory-page");
    const list = node("div"), status = node("p", "", "hint"), more = node("button", "", "secondary");
    status.setAttribute("role", "status");
    section.append(list, status, more);
    const seen = new Set();
    let next = null;
    async function load() {
      if (more.disabled || more.hidden) return;
      more.disabled = true;
      more.textContent = "正在加载…";
      try {
        const suffix = next ? "?" + new URLSearchParams(next) : "";
        const page = await api("/memories/" + kind + suffix);
        if (current !== ticket) return;
        const scroll = $("memory-view").scrollTop;
        for (const item of page.items) {
          if (seen.has(item.id)) continue;
          list.append(render(item));
          seen.add(item.id);
        }
        next = page.next;
        more.hidden = !next;
        more.textContent = "加载更早的" + label;
        status.textContent = next ? "" : seen.size ? "已显示全部" + label : "暂无" + label;
        $("memory-view").scrollTop = scroll;
      } catch (error) {
        status.textContent = error.message;
        more.textContent = "重试加载" + label;
      } finally { more.disabled = false; }
    }
    more.onclick = load;
    load();
    return section;
  }

  async function open() {
    const current = ++ticket, body = $("memory-body");
    $("archive-dialog").close();
    body.textContent = "正在读取…";
    $("memory-view").showModal();
    $("memory-view").scrollTop = 0;
    try {
      const [sp, overview] = await Promise.all(
        ["/profile", "/overview"].map(path => api(path)));
      if (ticket !== current) return;
      const now = node("section", undefined, "memory-now");
      const amount = (v, unit = sp.currency) => v == null ? "未知" : grouped(v) + " " + unit;
      now.append(node("h3", "当前已确认 · 档案 v" + sp.version),
        node("p", "月收入 " + amount(sp.income) + " · 月支出 " + amount(sp.expenses)),
        node("p", "储蓄预算 " + amount(sp.savings_budget) + " · 投资预算 " + amount(sp.investment_budget)));
      for (const g of sp.goals) now.append(node("p", g.name + " · " + g.currency + " · 已存 " + grouped(g.saved_amount) + " / " + grouped(g.target_amount)));
      body.replaceChildren(now, node("h3", "跨会话回顾"),
        node("p", "历史讨论和计划可能已变化，以当前档案为准。", "hint"));
      if (inFlight.size) body.append(node("p", "归档尚在进行，请稍后重新打开。", "feedback warning"));
      if (overview) drawSummary(body, overview.content);
      else body.append(node("p", "暂无记忆。可在 AI 助手中归档完整对话。", "empty"));
      body.append(node("h3", "会话归档 · 核对 AI 记忆"), historySection("summaries", "归档", source, current),
        node("h3", "财务变更 · 核对修改依据"),
        node("p", "对照提出修改时的原话，核对改动内容和处理结果。只有已应用的变更才会写入档案。", "hint"),
        historySection("changes", "变更", changeDetail, current));
    } catch (error) { body.textContent = error.message; }
  }
  $("show-memories").onclick = $("chat-memories").onclick = open;
  function clearNotice(id) {
    if (lastNotice === id && !inFlight.size) say("auto-status", "");
  }
  return {ask, leave, clearNotice};
}
