"use strict";

// 所有金额和数量从 input.value 原样取得；只把空白规范为 null，不做浮点转换。
(() => {
  const $ = (id) => document.getElementById(id);
  const root = document.body.dataset.apiRoot;
  const finance = ["income", "expenses", "cash", "debt", "savings_budget", "investment_budget"];
  const labels = {income: "每月收入", expenses: "每月支出", cash: "当前现金", debt: "当前负债", savings_budget: "每月储蓄预算", investment_budget: "每月投资预算"};
  const riskNames = {low: "低风险", medium: "中等风险", high: "高风险"};
  const summaryNames = {facts: "重要事实", decisions: "历史决策", reasons: "原因", plans: "假设或计划", confirmed: "当时确认的状态（不等于当前档案）", todos: "待办", unresolved: "未决事项"};
  const state = {profile: null, dirty: false, saving: false, profileRequest: 0, conversations: [], active: "", sessionRequest: 0, listRequest: 0, sending: false, archiving: false, archives: new Map(), drafts: new Map(), chatTurns: new Map(), chatRequests: new Map(), changesRequest: 0, changesBusy: false, market: new Map(), chatLoaded: false};

  function node(tag, content, className) {
    const item = document.createElement(tag);
    if (content !== undefined) item.textContent = content;
    if (className) item.className = className;
    return item;
  }
  function icon(name) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "#i-" + name);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    svg.append(use);
    return svg;
  }
  function say(id, message, kind = "") {
    $(id).textContent = message;
    $(id).className = kind ? `feedback ${kind}` : "";
  }
  const nullable = (value) => value.trim() === "" ? null : value.trim();
  const shown = (value) => value === null || value === undefined ? "未填写" : String(value);
  const time = value => value ? new Date(value).toLocaleString("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
  }) : "—";
  function dirty() {
    if (!state.dirty || !$("draft-note").textContent) {
      $("profile-form").before($("profile-status"));
      say("profile-status", "有未保存的修改", "warning");
    }
    state.dirty = true;
    $("draft-note").textContent = "草稿尚未保存";
  }
  function same(a, b, keys) { return b && keys.every((key) => a[key] === b[key]); }

  async function api(path, method = "GET", value) {
    let result;
    try {
      result = await fetch(root + path, {method, cache: "no-store", credentials: "same-origin", headers: {Accept: "application/json", ...(value === undefined ? {} : {"Content-Type": "application/json"})}, ...(value === undefined ? {} : {body: JSON.stringify(value)})});
    } catch {
      throw new Error("无法连接本地服务，请检查应用是否仍在运行。输入已保留。");
    }
    let payload;
    try { payload = await result.json(); } catch { throw new Error("服务返回了无法识别的响应，请稍后重试。"); }
    if (!result.ok) {
      const failure = new Error(payload.error?.message || "操作未完成。");
      failure.status = result.status;
      failure.code = payload.error?.code;
      throw failure;
    }
    return payload.data;
  }

  function confirmAction(title, description) {
    const dialog = $("confirm-dialog");
    $("confirm-title").textContent = title;
    $("confirm-text").textContent = description;
    dialog.returnValue = "";
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), {once: true});
      dialog.showModal();
    });
  }

  function currencyOptions(select, selected, blank = false) {
    const codes = ["CNY", "USD", "HKD", "EUR", "GBP", "JPY"];
    const names = {CNY: "人民币 CNY", USD: "美元 USD", HKD: "港币 HKD", EUR: "欧元 EUR", GBP: "英镑 GBP", JPY: "日元 JPY"};
    if (selected && !codes.includes(selected)) codes.push(selected);
    select.replaceChildren();
    if (blank) select.append(new Option("未填写", ""));
    for (const code of codes) select.append(new Option(names[code] || code, code));
    select.value = selected || "";
  }
  function control(row, field, title, value, type = "text", required = false) {
    const label = node("label", title);
    const input = document.createElement(type === "currency" ? "select" : "input");
    input.dataset.field = field;
    if (type === "currency") currencyOptions(input, value || "CNY");
    else { input.type = type; input.value = value ?? ""; input.placeholder = "未填写"; }
    if (["target_amount", "saved_amount", "monthly_contribution", "quantity", "unit_cost"].includes(field)) input.inputMode = "decimal";
    input.required = required;
    label.append(input);
    row.append(label);
  }
  function emptyRows(kind) {
    const list = $(kind === "goal" ? "goals" : "holdings");
    list.querySelector(".empty")?.remove();
    if (!list.querySelector("[data-item]")) list.append(node("p", kind === "goal" ? "暂无财务目标。" : "暂无持仓。", "empty"));
  }
  function addRow(kind, value = {}) {
    const row = node("fieldset", undefined, "item-row");
    row.dataset.item = kind;
    row.dataset.id = value.id || crypto.randomUUID();
    row.append(node("legend", kind === "goal" ? "财务目标" : "持仓记录"));
    const grid = node("div", undefined, "form-grid");
    row.append(grid);
    if (kind === "goal") {
      control(grid, "name", "目标名称", value.name, "text", true);
      control(grid, "target_amount", "目标金额", value.target_amount);
      control(grid, "currency", "目标币种", value.currency || $("profile-currency").value || state.profile?.currency, "currency");
      control(grid, "saved_amount", "已储蓄金额", value.saved_amount);
      control(grid, "monthly_contribution", "每月计划投入", value.monthly_contribution);
      control(grid, "target_date", "目标日期", value.target_date, "date");
    } else {
      control(grid, "asset_code", "资产名称或代码", value.asset_code, "text", true);
      control(grid, "quantity", "持仓数量", value.quantity);
      control(grid, "unit_cost", "单位成本", value.unit_cost);
      control(grid, "currency", "持仓币种", value.currency || $("profile-currency").value || state.profile?.currency, "currency");
    }
    const remove = node("button", kind === "goal" ? "删除此目标" : "删除此持仓", "danger secondary");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      if (await confirmAction("确认删除？", "该项将从当前草稿移除，点击“保存财务档案”后才写入数据库。")) {
        row.remove(); dirty(); emptyRows(kind);
      }
    });
    row.append(remove);
    const list = $(kind === "goal" ? "goals" : "holdings");
    list.querySelector(".empty")?.remove();
    list.append(row);
    return row;
  }
  function installProfile(profile) {
    state.profile = profile;
    state.dirty = false;
    $("draft-note").textContent = "";
    $("profile-save").disabled = false;
    for (const field of finance) $(field).value = profile[field] ?? "";
    currencyOptions($("profile-currency"), profile.currency, true);
    $("profile-currency").disabled = Boolean(profile.currency);
    showCurrency();
    $("profile-risk").value = profile.risk_preference ?? "";
    $("profile-version").textContent = `档案版本 ${profile.version} · 更新于 ${time(profile.updated_at)}`;
    $("goals").replaceChildren(); $("holdings").replaceChildren();
    profile.goals.forEach((goal) => addRow("goal", goal));
    profile.holdings.forEach((holding) => addRow("holding", holding));
    emptyRows("goal"); emptyRows("holding");
    $("profile-fields").disabled = false;
  }
  async function loadProfile(preserveDirty = true) {
    const ticket = ++state.profileRequest;
    $("profile-form").before($("profile-status"));
    say("profile-status", "正在读取档案…");
    if (!preserveDirty) $("profile-fields").disabled = $("profile-save").disabled = true;
    try {
      const profile = await api("/profile");
      if (ticket !== state.profileRequest) return;
      if (preserveDirty && state.dirty) {
        $("profile-version").textContent = `当前服务器版本 ${profile.version}；草稿仍基于版本 ${state.profile.version}`;
        say("profile-status", "最新档案已读取，未覆盖你的草稿。请点击重新读取档案，核对后再保存。", "warning");
      } else { installProfile(profile); say("profile-status", ""); }
    } catch (error) { if (ticket === state.profileRequest) say("profile-status", error.message, "error"); }
    finally { if (ticket === state.profileRequest && state.profile && !state.saving) $("profile-fields").disabled = $("profile-save").disabled = false; }
  }
  // 已保存的基础金额固定两位小数。只补齐比较时省略的零，提交仍用原始文本。
  function sameAmount(input, saved) {
    if (input === saved) return true;
    if (input === null || !/^\d+(?:\.\d)?$/.test(input)) return false;
    return (input.includes(".") ? input + "0" : input + ".00") === saved;
  }
  function profileChanges() {
    const profile = state.profile;
    const changes = [];
    const values = Object.fromEntries(finance.map((key) => [key, nullable($(key).value)]));
    const currency = $("profile-currency").value;
    if (currency !== (profile.currency ?? "") || finance.some((key) => !sameAmount(values[key], profile[key]))) {
      if (!currency) throw new Error("请先选择基础财务币种。输入已保留。");
      changes.push({op: "set_finances", currency, values});
    }
    const risk = $("profile-risk").value || null;
    if (risk !== profile.risk_preference) changes.push({op: "set_risk", value: risk});
    for (const kind of ["goal", "holding"]) {
      const original = profile[kind === "goal" ? "goals" : "holdings"];
      const seen = new Set();
      const keys = kind === "goal" ? ["id", "name", "target_amount", "currency", "target_date", "saved_amount", "monthly_contribution"] : ["id", "asset_code", "quantity", "unit_cost", "currency"];
      for (const row of document.querySelectorAll(`[data-item="${kind}"]`)) {
        const value = {id: row.dataset.id};
        for (const key of keys.slice(1)) value[key] = nullable(row.querySelector(`[data-field="${key}"]`).value);
        seen.add(value.id);
        if (!same(value, original.find((item) => item.id === value.id), keys)) changes.push({op: `set_${kind}`, [kind]: value});
      }
      for (const item of original) if (!seen.has(item.id)) changes.push({op: `remove_${kind}`, id: item.id});
    }
    return changes;
  }
  function showCurrency() {
    const unit = $("profile-currency").value;
    for (const label of document.querySelectorAll(".finance-unit")) label.textContent = unit;
  }
  $("profile-currency").addEventListener("change", showCurrency);
  $("profile-form").addEventListener("input", dirty);
  $("profile-form").addEventListener("change", dirty);
  $("goal-add").addEventListener("click", () => { addRow("goal").querySelector("input").focus(); dirty(); });
  $("holding-add").addEventListener("click", () => { addRow("holding").querySelector("input").focus(); dirty(); });
  $("profile-reload").addEventListener("click", async () => {
    if (state.saving) return;
    if (!state.dirty || await confirmAction("重新读取档案？", "当前未保存的草稿将被最新档案替换，请先记录需要保留的输入。")) await loadProfile(false);
  });
  $("profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.saving || !state.profile) return;
    const footer = $("profile-footer");
    const status = $("profile-status");
    const bottom = footer.contains(event.submitter);
    if (bottom) footer.prepend(status);
    else $("profile-form").before(status);
    const report = (message, kind) => {
      $("draft-note").textContent = "";
      say("profile-status", message, kind);
      if (!$("panel-profile").hidden) (bottom ? footer : status).scrollIntoView({block: "nearest"});
    };
    let changes;
    try { changes = profileChanges(); } catch (error) { report(error.message, "error"); return; }
    if (!changes.length) {
      state.dirty = false;
      report("没有需要保存的修改。");
      return;
    }
    state.saving = true;
    ++state.profileRequest;
    $("profile-save").disabled = true;
    $("profile-fields").disabled = true; $("profile-reload").disabled = true;
    report("正在保存…");
    try {
      const profile = await api("/profile", "PATCH", {expected_version: state.profile.version, changes});
      ++state.profileRequest;
      installProfile(profile);
      loadDashboard();
      if (!$("panel-changes").hidden) loadChanges();
      report(`保存成功，当前档案版本 ${profile.version}。`, "success");
    } catch (error) {
      report(error.status === 409
        ? "档案版本冲突，草稿已保留。请先复制需要保留的内容，再点击顶部「重新读取档案」，核对后重新填写并保存。"
        : error.message, "error");
    } finally { state.saving = false; $("profile-save").disabled = false; $("profile-fields").disabled = false; $("profile-reload").disabled = false; }
  });

  function drawSummary(container, content) {
    for (const [key, title] of Object.entries(summaryNames)) {
      if (!content[key]?.length) continue;
      container.append(node("h4", title));
      const list = node("ul");
      content[key].forEach((value) => list.append(node("li", value, "preserve-text")));
      container.append(list);
    }
  }
  let overviewTicket = 0;
  async function loadOverview() {
    const ticket = ++overviewTicket;
    try {
      const overview = await api("/overview");
      if (ticket !== overviewTicket) return;
      $("overview").replaceChildren();
      if (!overview) { $("overview").append(node("p", "暂无历史决策概览。", "empty")); return; }
      $("overview").append(node("p", `概览第 ${overview.version} 版 · ${time(overview.created_at)} · 依据 ${overview.summary_ids.length} 份历史摘要`));
      drawSummary($("overview"), overview.content);
    } catch (error) { if (ticket === overviewTicket) $("overview").replaceChildren(node("p", error.message, "feedback error")); }
  }
  const messagesBox = $("messages");
  const nearEnd = () => messagesBox.scrollHeight - messagesBox.clientHeight - messagesBox.scrollTop < 64;
  const scrollEnd = () => { messagesBox.scrollTop = messagesBox.scrollHeight; };
  async function loadSession(conversationId, keepPosition = false) {
    const position = keepPosition && !nearEnd() ? messagesBox.scrollTop : null;
    $("message-send").disabled = true;
    const ticket = ++state.sessionRequest;
    if (!keepPosition) messagesBox.replaceChildren(node("p", "正在读取消息…", "empty"));
    $("summaries").replaceChildren();
    $("archive-generate").disabled = true;
    $("memory").classList.remove("unarchived");
    say("archive-status", "正在检查可归档范围…");
    if (!conversationId) { $("messages").replaceChildren(node("p", "暂无会话，请先新建会话。", "empty")); say("chat-status", ""); say("archive-status", "选择会话后检查可归档范围。"); return; }
    say("chat-status", "正在读取会话…");
    try {
      const base = `/conversations/${encodeURIComponent(conversationId)}`;
      const [history, summaries, archive] = await Promise.all([api(`${base}/chat`), api(`${base}/summaries`), api(`${base}/archive`)]);
      if (ticket !== state.sessionRequest || conversationId !== state.active) return;
      const {messages, turns} = history;
      state.archives.set(conversationId, archive);
      $("memory").classList.toggle("unarchived", Boolean(archive.can_archive || archive.pending));
      $("memory").title = archive.pending ? "请查看归档状态" : archive.can_archive ? "有新对话待归档" : "查看历史记忆";
      const pendingArchive = archive.pending;
      const latestArchive = archive.latest;
      const previousArchive = latestArchive ? `已归档 #${latestArchive.first_sequence}–#${latestArchive.last_sequence}，摘要第 ${latestArchive.summary.version} 版，新建 ${latestArchive.candidate_count} 个待确认项（来源及当前状态见待确认变更页）。` : "";
      const archiveButton = $("archive-generate");
      archiveButton.textContent = pendingArchive?.can_retry ? "重试归档（可能计费）" : "生成归档摘要";
      archiveButton.disabled = state.sending === conversationId || state.archiving || !(pendingArchive?.can_retry || archive.can_archive);
      say("archive-status", state.archiving ? (state.archiving === conversationId ? "正在归档，请勿重复点击。" : "其他会话正在归档，请稍后再试。") : pendingArchive ? `${previousArchive} ${pendingArchive.error?.message || `正在归档 #${pendingArchive.first_sequence}–#${pendingArchive.last_sequence}；可重新读取状态，服务中断后 ${time(pendingArchive.lease_until)} 起可明确重试。`}` : `${previousArchive} ${archive.next_range ? `下次范围 #${archive.next_range.first_sequence}–#${archive.next_range.last_sequence}。` : ""} ${archive.notice}`, pendingArchive?.error ? "error" : latestArchive ? "success" : "");
      state.chatTurns.set(conversationId, turns);
      const unfinished = turns.find((turn) => turn.status !== "succeeded");
      const turnFor = new Map(turns.map((turn) => [turn.user_message.id, turn]));
      const uncertain = state.chatRequests.get(conversationId);
      if (uncertain && turns.some((turn) => turn.id === uncertain.id)) {
        state.chatRequests.delete(conversationId);
        if (state.drafts.get(conversationId) === uncertain.content) state.drafts.set(conversationId, "");
        if ($("message-text").value === uncertain.content) $("message-text").value = state.drafts.get(conversationId) || "";
      }
      $("messages").replaceChildren();
      if (!messages.length) $("messages").append(node("p", "当前会话还没有消息。", "empty"));
      for (const message of messages) {
        const row = node("article", undefined, `message message-${message.role}`);
        const role = {user: "我", assistant: "AI 助手", system: "系统（历史记录）", tool: "工具（历史记录）"}[message.role];
        row.append(node("p", role + " · " + time(message.created_at), "meta"), node("p", message.content, "preserve-text"));
        const turn = turnFor.get(message.id);
        if (turn?.status === "running") row.append(node("p", `正在等待模型回复；可重新读取会话。若服务中断，${time(turn.lease_until)} 后可明确重试。`, "feedback warning"));
        if (turn?.error) row.append(node("p", `尚无已保存的助手回复：${turn.error.message}`, "feedback error"));
        if (turn?.can_retry) {
          const retry = node("button", "重试这条问题（可能计费）", "secondary");
          retry.disabled = state.sending;
          retry.addEventListener("click", () => sendChat(conversationId, null, turn.id));
          row.append(retry);
        }
        if (message.role === "assistant") {
          const source = turns.find((item) => item.assistant_message?.id === message.id);
          if (source) {
            const info = node("details");
            info.append(node("summary", "回复信息"), node("p", `模型：${source.model || "响应未提供"} · Token：${source.usage ? Object.entries(source.usage).map(([k, v]) => `${k}=${v}`).join("，") : "响应未提供，不估算"}`, "meta"));
            row.append(info);
          }
        }
        $("messages").append(row);
      }
      if (state.preview?.id === conversationId && !turns.some(t => t.id === state.preview.requestId && t.status === "succeeded")) {
        // 切回正在生成的会话时，重新接上同一预览节点，不重复显示用户原文。
        if (!turns.some(turn => turn.id === state.preview.requestId)) {
          messagesBox.querySelector(".empty")?.remove();
          messagesBox.append(state.preview.userRow);
        }
        messagesBox.append(state.preview.assistantRow);
      }
      if (!summaries.length) $("summaries").append(node("p", "暂无摘要。完整轮次可点击生成归档摘要；自动归档可在归档与摘要中开启。", "empty"));
      for (const summary of summaries) {
        const detail = node("details");
        detail.open = summary.id === latestArchive?.summary?.id;
        detail.append(node("summary", `摘要第 ${summary.version} 版 · 覆盖消息 #${summary.first_sequence}–#${summary.last_sequence}`));
        drawSummary(detail, summary.content); $("summaries").append(detail);
      }
      $("message-send").disabled = state.sending || !!unfinished;
      $("message-text").disabled = !!unfinished;
      say("chat-status", unfinished ? "当前问题未完成，请等待或使用原问题的重试按钮；原文已保存。" : state.sending && state.sending !== conversationId ? "其他会话正在生成，完成后即可发送。" : "", unfinished ? "warning" : "success");
      if ($("panel-chat").hidden) state.pendingScroll = position ?? "end";
      else if (position === null) scrollEnd();
      else messagesBox.scrollTop = position;
    } catch (error) { if (ticket === state.sessionRequest && conversationId === state.active) { $("messages").replaceChildren(); say("chat-status", error.message, "error"); say("archive-status", `无法读取归档状态：${error.message}`, "error"); } }
  }
  function selectConversation(id) {
    if (state.active && id !== state.active) memoryView.leave(state.active);
    if (state.active) state.drafts.set(state.active, $("message-text").value);
    state.active = id;
    say("archive-result", "");
    say("app-status", "");
    $("conversation-name").textContent = state.conversations.find(c => c.id === id)?.title || "AI 助手";
    for (const button of $("sessions").children) button.setAttribute("aria-pressed", String(button.dataset.id === id));
    $("conversation-select").value = id;
    $("message-text").value = state.drafts.get(id) || "";
    $("message-text").disabled = !id;
    $("message-send").disabled = true;
    return loadSession(id);
  }
  async function loadConversations(preferred) {
    const ticket = ++state.listRequest;
    say("chat-status", "正在读取会话列表…");
    try {
      const conversations = await api("/conversations");
      if (ticket !== state.listRequest) return;
      state.chatLoaded = true;
      state.conversations = conversations;
      const select = $("conversation-select"); select.replaceChildren();
      conversations.forEach((value) => select.append(new Option(value.title, value.id)));
      select.disabled = !conversations.length;
      $("sessions").replaceChildren();
      for (const value of conversations) {
        const button = node("button");
        button.dataset.id = value.id;
        button.append(icon("chat"), node("span", value.title));
        button.addEventListener("click", () => selectConversation(value.id));
        $("sessions").append(button);
      }
      const selected = preferred || state.active;
      await selectConversation(conversations.some((c) => c.id === selected) ? selected : (conversations[0]?.id || ""));
      await loadOverview();
    } catch (error) { if (ticket === state.listRequest) say("chat-status", error.message, "error"); }
  }
  $("conversation-select").addEventListener("change", (event) => selectConversation(event.target.value));
  $("chat-reload").addEventListener("click", () => loadConversations());
  $("new-session").addEventListener("click", () => {
    say("create-error", "");
    $("create-session").showModal();
    $("conversation-title").focus();
  });
  $("memory").addEventListener("click", () => $("archive-dialog").showModal());
  $("conversation-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.target.querySelector("button[type=submit]");
    if (button.disabled) return;
    const title = $("conversation-title").value;
    button.disabled = true;
    try {
      const created = await api("/conversations", "POST", {title});
      if ($("conversation-title").value === title) $("conversation-title").value = "";
      await loadConversations(created.id);
      if (state.question && state.active === created.id) {
        $("message-text").value = state.question;
        state.drafts.set(created.id, state.question);
      }
      $("create-session").close();
      $("message-text").focus();
    } catch (error) { say("create-error", error.message, "error"); }
    finally { button.disabled = false; }
  });
  $("message-text").addEventListener("input", () => { if (state.active) state.drafts.set(state.active, $("message-text").value); });
  async function streamChat(id, content, requestId) {
    const userRow = node("article", undefined, "message message-user");
    userRow.append(node("p", "用户 · 正在提交", "meta"), node("p", content, "preserve-text"));
    const assistantRow = node("article", undefined, "message message-assistant");
    assistantRow.append(node("p", "助手 · 生成中（暂未保存）…", "meta"));
    const answerText = node("p", "", "preserve-text");
    assistantRow.append(answerText);
    state.preview = {id, requestId, userRow, assistantRow};
    if (state.active === id) {
      $("messages").querySelector(".empty")?.remove();
      $("messages").append(userRow, assistantRow);
      scrollEnd();
    }

    const response = await fetch(`${root}/conversations/${encodeURIComponent(id)}/chat/stream`, {
      method: "POST", cache: "no-store", credentials: "same-origin",
      headers: {Accept: "text/event-stream", "Content-Type": "application/json"},
      body: JSON.stringify({content, request_id: requestId})
    });
    if (!response.ok) {
      let payload;
      try { payload = await response.json(); } catch { payload = null; }
      throw new Error(payload?.error?.message || "流式请求未能启动，请重新读取会话状态。");
    }
    if (!response.body?.getReader) throw new Error("当前浏览器不支持流式读取，请升级浏览器后重试。输入已保留。");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let completed = null;
    function handleFrame(frame) {
      const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (!data) return;
      let event;
      try { event = JSON.parse(data); } catch { throw new Error("流式响应格式异常；请重新读取会话确认状态。"); }
      if (event.type === "delta" && typeof event.text === "string") {
        const follow = nearEnd();
        answerText.textContent += event.text;
        assistantRow.querySelector(".meta").textContent = "助手 · 生成中（暂未保存）…";
        if (follow && assistantRow.isConnected) scrollEnd();
      } else if (event.type === "tool") {
        // 前一轮文字是工具调用前的临时说明，不属于正式回答。
        answerText.textContent = "";
        assistantRow.querySelector(".meta").textContent = `助手 · ${event.message}…`;
      } else if (event.type === "complete") {
        completed = event.turn;
        answerText.textContent = completed?.assistant_message?.content ?? "";
        assistantRow.querySelector(".meta").textContent = completed?.status === "succeeded" ? "助手 · 回复已保存" : "助手 · 回复未完成";
      } else if (event.type === "error") {
        throw new Error(event.message || "流式连接中断，请重新读取会话状态。");
      }
    }
    try {
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        let boundary;
        while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
          const frame = buffer.slice(0, boundary);
          const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)[0];
          buffer = buffer.slice(boundary + separator.length);
          handleFrame(frame);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleFrame(buffer);
    } finally {
      if (!completed) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!completed) throw new Error("流式连接结束，但没有收到最终保存状态。请重新读取会话，不要直接重复发送。");
    return completed;
  }

  async function sendChat(id, content, retryId = null) {
    if (state.sending || !id || id !== state.active) return;
    if (retryId && !await confirmAction("重试原问题", "将使用已保存的用户原文重新请求模型，不再插入用户消息；可能再次计费。")) return;
    if (state.sending || id !== state.active) return;
    const title = state.conversations.find((c) => c.id === id)?.title || "原会话";
    if (!retryId) state.drafts.set(id, content);
    const previous = state.chatRequests.get(id);
    const request = retryId ? null : (previous?.content === content ? previous : {id: crypto.randomUUID(), content});
    if (request) state.chatRequests.set(id, request); // HTTP 结果不确定时再次提交沿用同一标识。
    say("app-status", "");
    state.sending = id; $("message-send").disabled = true;
    $("archive-generate").disabled = true;
    say("chat-status", "正在生成回复，请勿重复点击…");
    try {
      const base = `/conversations/${encodeURIComponent(id)}/chat`;
      const turn = retryId ? await api(`${base}/${encodeURIComponent(retryId)}/retry`, "POST", {}) : await streamChat(id, content, request.id);
      if (request) state.chatRequests.delete(id);
      if (!retryId && state.drafts.get(id) === content) state.drafts.set(id, "");
      if (state.active === id) $("message-text").value = state.drafts.get(id) || "";
      if (turn.status !== "succeeded" && state.active === id) {
        say("app-status", `「${title}」尚未取得已保存的回复，请查看原问题状态。`, "warning");
      }
    } catch (error) {
      say("app-status", `「${title}」${error.message} 请重新读取会话确认状态；若原请求尚未保存，再次发送相同草稿会沿用请求标识。`, "error");
    } finally {
      state.preview = null;
      state.sending = false;
      if ($("panel-chat").hidden || state.active !== id) memoryView.leave(id);
      if (!$("panel-market").hidden) loadMarket();
      if (state.active) await loadSession(state.active, true);
    }
  }
  $("message-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.sending || !state.active || $("message-send").disabled) return;
    await sendChat(state.active, $("message-text").value);
  });

  $("archive-generate").addEventListener("click", async () => {
    const id = state.active;
    const archive = state.archives.get(id);
    if (!id || !archive || state.archiving || $("archive-generate").disabled) return;
    const retry = archive.pending?.can_retry ? archive.pending.id : null;
    if (!await confirmAction(retry ? "明确重试归档？" : "生成归档摘要？", "将调用外部模型，可能计费。保存结构化摘要和跨会话记忆；有可核对依据时仅生成待确认候选，确认前不改变财务档案。")) return;
    if (state.archiving) return;
    memoryView.clearNotice(id);
    say("archive-result", "");
    state.archiving = id;
    $("archive-generate").disabled = true;
    say("archive-status", "正在生成并校验归档摘要，请勿重复点击…");
    try {
      const base = `/conversations/${encodeURIComponent(id)}/archive`;
      const result = retry ? await api(`${base}/${encodeURIComponent(retry)}/retry`, "POST", {}) : await api(base, "POST", archive.next_range);
      if (state.active === id) say("archive-result", result.status === "succeeded" ? `归档成功：消息 #${result.first_sequence}–#${result.last_sequence}，新建 ${result.candidate_count} 个待确认项。当前档案未改变。` : result.error?.message || "归档仍在处理中，请重新读取状态。", result.status === "succeeded" ? "success" : "warning");
      loadDashboard();
      if (state.active === id) $("summaries").parentElement.open = true;
    } catch (error) {
      if (state.active === id) say("archive-result", `${error.message} 原聊天及先前归档保留，请重新读取会话确认状态。`, "error");
    } finally {
      state.archiving = false;
      if (state.active) await loadSession(state.active, true);
      await loadOverview();
      if (!$("panel-changes").hidden) await loadChanges();
    }
  });

  function describeOperations(operations, profile = state.profile) {
    return operations.map((change) => {
      if (change.op === "set_finances") return Object.entries(change.values).map(([key, value]) => `${labels[key] || key}：${value === null ? "未知（清空该数值）" : shown(value)} ${change.currency}`).join("\n");
      if (change.op === "set_risk") return `风险偏好：${riskNames[change.value] || "未填写"}`;
      if (change.op === "update_goal") {
        const fields = {name:"目标名称", target_amount:"目标金额", saved_amount:"已储蓄金额",
          monthly_contribution:"每月计划投入", target_date:"截止日期"};
        const lines = Object.entries(change.fields).map(([key, {before, after}]) => {
          const unit = ["name", "target_date"].includes(key) ? "" : " " + change.currency;
          return fields[key] + " · " + shown(before) + " → " + (after === null ? "清空" : after) + unit;
        });
        return ["更新目标 · " + change.name, ...lines].join("\n");
      }
      if (["set_goal", "create_goal", "goal_snapshot"].includes(change.op)) {
        const g = change.goal;
        const existing = profile?.goals.find(item => item.id === g.id);
        const terms = item => [item.name + " · " + item.currency, "目标金额 " + shown(item.target_amount),
          ...("saved_amount" in item ? ["已储蓄 " + shown(item.saved_amount)] : []),
          ...("monthly_contribution" in item ? ["月投入 " + shown(item.monthly_contribution)] : []),
          "目标日期 " + shown(item.target_date)].join("\n");
        if (change.op === "create_goal") return "新增目标\n" + terms(g);
        if (change.op === "goal_snapshot") return "目标候选内容（缺少历史基线，非最终状态）\n" + terms(g);
        if (!profile) return terms(g);
        return existing ? "更新目标 · 当前\n" + terms(existing) + "\n拟改为\n" + terms(g) : "新增目标\n" + terms(g);
      }
      if (change.op === "set_holding") { const h = change.holding; return `保存持仓：${h.asset_code}\n数量：${shown(h.quantity)}\n单位成本：${shown(h.unit_cost)} ${h.currency}`; }
      const items = change.op === "remove_goal" ? profile?.goals : profile?.holdings;
      const found = items?.find((item) => item.id === change.id);
      return `删除${change.op === "remove_goal" ? "财务目标" : "持仓"}：${found?.name || found?.asset_code || `编号 ${change.id}`}`;
    }).join("\n\n");
  }
  function comparison(change, profile) {
    const box = node("div", undefined, "comparison");
    const pair = (label, before, after) => {
      const row = node("div");
      const multiline = before.includes("\n") || after.includes("\n");
      if (multiline) row.className = "record-diff";
      row.append(node("b", label), node("span", (multiline ? "当前\n" : "当前 · ") + before),
        node("span", "→", "arrow"), node("strong", (multiline ? "拟改为\n" : "拟改为 ") + after));
      box.append(row);
    };
    for (const op of change.display_operations || change.operations) {
      if (["update_goal", "create_goal", "goal_snapshot"].includes(op.op)) {
        box.append(node("p", describeOperations([op], null), "goal-diff"));
      } else if (op.op === "set_finances") {
        for (const [key, val] of Object.entries(op.values)) {
          const current = profile[key] == null ? "未填写" : profile[key] + " " + profile.currency;
          pair(labels[key], current, val == null ? "清空" : val + " " + op.currency);
        }
      } else if (op.op === "set_risk") {
        pair("风险偏好", riskNames[profile.risk_preference] || "未填写", riskNames[op.value] || "清空");
      } else {
        const kind = op.op.endsWith("goal") ? "goal" : "holding";
        const found = profile[kind + "s"].find(item => item.id === (op.id || op[kind]?.id));
        pair(kind === "goal" ? (op.id ? "删除目标" : found ? "更新目标" : "新增目标") : "持仓",
          found ? describeOperations([{op: "set_" + kind, [kind]: found}], null) : "无记录",
          op.id ? "删除" : describeOperations([op], null));
      }
    }
    return box;
  }
  function setChangesBusy(value) {
    state.changesBusy = value;
    $("changes-reload").disabled = value;
    $("changes-list").querySelectorAll("button").forEach((button) => { button.disabled = value; });
  }
  function beginChangesOperation() {
    ++state.changesRequest;
    setChangesBusy(true);
    say("app-status", "");
    say("changes-status", "");
  }
  async function loadChanges() {
    const ticket = ++state.changesRequest;
    say("changes-status", "正在读取候选…");
    $("changes-list").replaceChildren();
    try {
      const [rows, profile] = await Promise.all([api("/profile-changes"), api("/profile")]);
      if (ticket !== state.changesRequest) return;
      rows.sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending"));
      if (!rows.length) $("changes-list").append(node("p", "暂无候选。可在对话记录中显式归档，生成有原文依据的候选。", "empty"));
      const batches = new Map();
      for (const change of rows) {
        if (change.archive_id && !batches.has(change.archive_id)) {
          const members = rows.filter((row) => row.archive_id === change.archive_id);
          const pending = members.filter((row) => row.status === "pending");
          const group = node("article", undefined, "card batch");
          group.append(node("h3", `归档批次 · ${change.source_conversation.title}`));
          if (pending.length) {
            group.append(node("p", "请先逐条拒绝不想应用的项，再合并确认全部剩余项。单条确认仍可用，但可能使同批次其他项发生版本冲突。", "hint"));
            const confirmBatch = node("button", `合并确认剩余 ${pending.length} 项`);
            confirmBatch.disabled = state.changesBusy;
            confirmBatch.addEventListener("click", async () => {
              if (state.changesBusy) return;
              beginChangesOperation();
              try {
                const description = pending.map((row, index) => `${index + 1}. ${describeOperations(row.display_operations || row.operations, profile)}\n原始用户消息：${row.source_message.content}\n基于档案版本 ${row.base_version}`).join("\n\n");
                if (!await confirmAction("合并确认以下全部变更？", `${description}\n\n请核对模型是否正确理解原文及金额单位。列出的修改将同时生效，按同一基准版本合并写入；同一字段有不同目标值时将拒绝，不会覆盖。`)) {
                  say("changes-status", "已取消确认，未写入。");
                  return;
                }
                await api(`/profile-change-batches/${encodeURIComponent(change.archive_id)}/confirm`, "POST", {change_ids: pending.map((row) => row.id)});
                loadDashboard();
                await loadChanges();
                await loadProfile(true);
                say("app-status", "批次合并确认成功。档案页如有未保存草稿，请重新读取后核对。", "success");
              } catch (error) {
                say("changes-status", `${error.message} 请重新读取候选并核对；不会自动改版本重试。`, "error");
              } finally { setChangesBusy(false); }
            });
            group.append(confirmBatch);
          }
          batches.set(change.archive_id, group);
          $("changes-list").append(group);
        }
      }
      for (const change of rows) {
        const card = node("article", undefined, "candidate card");
        const status = {pending: "待确认", confirmed: "已确认", rejected: "已拒绝"}[change.status];
        card.dataset.status = change.status;
        card.append(node("h3", status));
        if (change.status === "pending") {
          card.append(comparison(change, profile));
        } else {
          const result = node("div", undefined, "history-result");
          result.append(node("span", change.status === "confirmed" ? "已应用" : "未应用 · 此次拒绝未修改档案"),
            node("strong", describeOperations(change.display_operations || change.operations, null)));
          card.append(result);
        }
        card.append(
          node("p", `来源会话 · ${change.source_conversation.title}`, "source"),
          node("blockquote", change.source_message.content, "preserve-text"),
          node("p", `基于档案版本 ${change.base_version} · ${time(change.created_at)}`, "meta"));
        if (change.status === "pending" && change.base_version !== profile.version) {
          card.append(node("p", "档案版本已变化，旧版本候选无法直接确认。", "feedback warning"));
        }
        if (change.processed_at) card.append(node("p", `处理时间：${time(change.processed_at)}${change.applied_version === null ? "" : ` · 应用后版本 ${change.applied_version}`}`, "meta"));
        if (change.status === "pending") {
          const actions = node("div", undefined, "actions");
          const confirm = node("button", "确认修改"); const reject = node("button", "拒绝此变更", "secondary");
          confirm.disabled = state.changesBusy; reject.disabled = state.changesBusy;
          const handle = async (action) => {
            if (state.changesBusy) return;
            beginChangesOperation();
            try {
              if (action === "confirm" && !await confirmAction("确认应用以下修改？", `${describeOperations(change.display_operations || change.operations, profile)}\n\n原始用户消息：${change.source_message.content}\n\n请核对模型是否正确理解原文及金额单位。仅在确认后写入当前档案；旧版本冲突将拒绝保存。`)) {
                say("changes-status", "已取消确认，未写入。");
                return;
              }
              await api(`/profile-changes/${encodeURIComponent(change.id)}/${action}`, "POST", {});
              loadDashboard();
              actions.remove();
              card.querySelector("h3").textContent = action === "confirm" ? "已确认" : "已拒绝";
              await loadChanges();
              if (action === "confirm") await loadProfile(true);
              say("app-status", action === "confirm" ? "变更已确认。档案页如有未保存草稿，请重新读取后核对。" : "候选已拒绝，当前档案未改变。", "success");
            } catch (error) { say("changes-status", error.message, "error"); }
            finally { setChangesBusy(false); }
          };
          confirm.addEventListener("click", () => handle("confirm")); reject.addEventListener("click", () => handle("reject"));
          actions.append(confirm, reject); card.append(actions);
        }
        (batches.get(change.archive_id) || $("changes-list")).append(card);
      }
      say("changes-status", "");
    } catch (error) { if (ticket === state.changesRequest) say("changes-status", error.message, "error"); }
  }
  $("changes-reload").addEventListener("click", loadChanges);

  const metricNames = {price: "股票价格", nav: "基金净值", index_level: "指数点位", spot_price: "贵金属日线收盘价"};
  const refreshNames = {not_requested: "仅查看缓存", not_needed: "命中有效缓存", updated: "刷新成功", failed: "本次刷新失败", superseded: "本次结果未覆盖已有缓存"};
  function drawMarket(model) {
    const {asset, result, loading, error, card} = model;
    const quote = result?.data;
    const simulated = quote?.is_simulated ?? asset.is_simulated;
    const {metric, unit, currency} = asset.metrics[0];
    const units = {currency_per_share: currency + "/股", currency_per_unit: currency + "/份", points: "点", cny_per_gram: "CNY/克", cny_per_kg: "CNY/千克"};
    // v5 茅台旧缓存仅记录 AKShare，无法反推具体上游。
    const legacy = asset.asset_id === "cn:stock:SHA:600519" && quote && result.refresh_status !== "updated";
    const upstream = {stock: legacy ? "不复权收盘" : "腾讯证券 · 不复权收盘", index: "新浪财经", fund: "天天基金 / 东方财富", commodity: "上海黄金交易所"};
    const type = asset.asset_type;
    const name = node("div", undefined, "asset");
    const symbol = node("i", undefined, type + (unit === "cny_per_kg" ? " silver" : ""));
    symbol.append(icon({stock:"market", index:"market", fund:"pie", commodity:"metal"}[type]));
    const label = node("div");
    const product = type !== "commodity" ? metricNames[metric] : unit === "cny_per_kg" ? "延期交收合约 · 日线收盘" : "现货实盘 · 日线收盘";
    label.append(node("h3", asset.display_name), node("p", product, "meta"));
    const open = node("button", "查看走势 ›", "open-trend");
    open.type = "button";
    open.setAttribute("aria-label", asset.display_name + " 查看走势");
    open.addEventListener("click", () => explorer.open(model));
    label.append(open);
    name.append(symbol, label);
    const price = node("div", undefined, "price");
    price.append(node("b", quote ? grouped(quote.value) : loading ? "读取中…" : "暂无数据", "quote-value"), node("span", units[unit], "meta"));
    const source = node("div", undefined, "origin");
    const dateOnly = quote?.data_time_kind === "date";
    const date = dateOnly ? quote.data_time : time(quote?.data_time);
    source.append(node("span", simulated ? "模拟数据" : "真实历史数据", "badge" + (simulated ? " demo" : "")),
      node("p", simulated ? "固定虚构样例" : "AKShare / " + upstream[type], "meta"), node("p", (dateOnly ? "数据日期 · " : "数据时间 · ") + date));
    const detail = node("details");
    const cache = {fresh:"缓存有效", stale:"缓存过期 · 旧值", missing:"无缓存"};
    detail.append(node("summary", loading ? "读取中…" : cache[result?.cache_status] || "读取失败"),
      node("p", "提供器 · " + asset.provider_id),
      node("p", "缓存有效仅表示近期获取，时间按本机时区显示。"),
      node("p", "获取 · " + time(quote?.fetched_at)), node("p", "过期 · " + time(quote?.expires_at)));
    const info = node("div", undefined, "cache " + result?.cache_status);
    info.append(detail, node("p", refreshNames[result?.refresh_status] || "", "meta"));
    const button = node("button", "手动刷新", "secondary");
    button.disabled = loading;
    button.addEventListener("click", () => loadQuote(model, true));
    card.replaceChildren(name, price, source, info, button);
    if (error || result?.error) card.append(node("p", error || result.error.message, "feedback warning"));
  }
  async function loadQuote(model, refresh = false) {
    if (model.refreshing) return;
    model.refreshing = refresh;
    const ticket = ++model.sequence;
    model.loading = true; model.error = ""; drawMarket(model);
    const value = {asset_id: model.asset.asset_id, metric: model.asset.metrics[0].metric};
    try {
      const result = refresh ? await api("/market/refresh", "POST", value) : await api(`/market/cache?${new URLSearchParams(value)}`);
      if (ticket === model.sequence) model.result = result;
    } catch (error) { if (ticket === model.sequence) model.error = error.message; }
    finally { if (ticket === model.sequence) { model.refreshing = false; model.loading = false; drawMarket(model); } }
  }
  let explorer;
  let marketTicket = 0;
  async function loadMarket() {
    const ticket = ++marketTicket;
    say("market-status", "正在读取资产目录与缓存…");
    try {
      if (!explorer) {
        const assets = await api("/market/assets");
        if (ticket !== marketTicket) return;
        explorer = marketExplorer({$, api, node, say, time, assets, models: state.market, loadQuote, drawMarket});
        explorer.show(assets);
      }
      await Promise.all([...state.market.values()].map((model) => loadQuote(model)));
      if (ticket === marketTicket) explorer.restoreNote();
    } catch (error) { if (ticket === marketTicket) say("market-status", error.message, "error"); }
  }
  $("market-reload").addEventListener("click", loadMarket);

  const tabs = [...document.querySelectorAll("[data-tab]")];
  function activateTab(button) {
    if (button.dataset.tab !== "chat" && !$("panel-chat").hidden) memoryView.leave(state.active);
    for (const tab of tabs) {
      const selected = tab === button;
      tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1;
      $(`panel-${tab.dataset.tab}`).hidden = !selected;
    }
    const name = button.dataset.tab;
    window.scrollTo(0, 0);
    say("app-status", "");
    if (name === "dashboard") loadDashboard();
    if (name === "market") loadMarket();
    if (name === "profile" && !state.dirty && !state.saving) return loadProfile();
    if (name === "changes" && !state.changesBusy) loadChanges();

    if (name === "chat") {
      if (!state.chatLoaded) loadConversations();
      if (state.pendingScroll != null) {
        if (state.pendingScroll === "end") scrollEnd();
        else messagesBox.scrollTop = state.pendingScroll;
        state.pendingScroll = null;
      }
    }
  }
  for (const tab of tabs) {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (tabs.indexOf(tab) + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
      tabs[index].focus(); activateTab(tabs[index]);
    });
  }
  $("about").addEventListener("click", () => $("about-dialog").showModal());
  for (const close of document.querySelectorAll("[data-close]")) {
    close.addEventListener("click", () => close.closest("dialog").close());
  }
  for (const action of document.querySelectorAll("[data-go]")) {
    action.addEventListener("click", async () => {
      const tab = $("tab-" + action.dataset.go);
      tab.focus();
      await activateTab(tab);
      if ($("panel-" + action.dataset.go).hidden) return;
      if (action.dataset.area) {
        const area = $("area-" + action.dataset.area);
        area.focus();
        area.scrollIntoView({block: "start"});
      }
    });
  }
  const memoryView = financialMemory({$, api, node, say, time, state, drawSummary, describeOperations,
    loadSession, loadChanges, loadOverview, refresh: () => loadDashboard()});
  const loadDashboard = dashboardView({$, api, node, say, time, icon, ask: memoryView.ask});
  loadDashboard();
})();
