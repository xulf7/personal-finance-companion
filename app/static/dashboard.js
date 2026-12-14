"use strict";

// 金额为后端十进制文本。仅插入分组符，不经浮点数转换。
function grouped(value) {
  if (value == null) return "未填写";
  const [whole, fraction] = value.split(".");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? "." + fraction : "");
}

function dashboardView({$, api, node, say, time, ask}) {
  let sequence = 0;
  function render({profile, pending_count, monthly_balance, budget_total, savings_percent, plans, over_budget}) {
    const currency = profile.currency;
    const money = (value, unit = currency) => {
      if (value == null) return "未填写";
      const negative = value.startsWith("-");
      const number = grouped(negative ? value.slice(1) : value);
      return (negative ? "-" : "") + (unit === "CNY" ? "¥" : unit + " ") + number;
    };
    $("snapshot").textContent = profile.version ? "已确认档案 · 更新于 " + time(profile.updated_at) : "从编辑档案开始，记录你的收入、支出与计划";
    $("pending").textContent = pending_count;
    $("pending").hidden = !pending_count;
    $("dash-pending").textContent = pending_count + " 项";
    document.querySelectorAll(".currency").forEach(el => { el.textContent = currency || "币种未填写"; });
    $("balance").textContent = monthly_balance == null ? "待补充" : money(monthly_balance);
    $("balance-note").textContent = monthly_balance == null ? "填写收入与支出后即可计算" : "收入减支出，预算不重复扣除";
    for (const field of ["cash", "debt", "income", "expenses", "savings_budget", "investment_budget"]) {
      $("dash-" + field).textContent = money(profile[field]);
    }
    $("budget-total").textContent = budget_total == null ? "待补充" : grouped(budget_total);
    $("balance").classList.toggle("long", $("balance").textContent.length > 13);
    $("budget-total").classList.toggle("long", $("budget-total").textContent.length > 8);
    document.querySelector(".flows").classList.toggle("long", [profile.income, profile.expenses].some(v => v?.length > 8));
    $("ring").classList.toggle("blank", savings_percent === null);
    $("ring").style.setProperty("--share", (savings_percent ?? "0") + "%");
    $("budget-note").textContent = budget_total == null ? "填齐两项预算后显示分配比例" :
      savings_percent === null ? "预算合计为零，暂无分配比例" : "储蓄与投资的计划金额，不代表实际支出";

    const goals = $("dash-goals"), holdings = $("dash-holdings");
    goals.replaceChildren();
    holdings.replaceChildren();
    if (!profile.goals.length) goals.append(node("p", "还没有目标，可在档案中设置目标金额与日期。", "empty"));
    $("allocation-note").hidden = !over_budget;
    $("allocation-note").textContent = over_budget ? "已知同币种目标月投入超出储蓄预算 " + money(over_budget) : "";
    const more = node("details");
    more.append(node("summary", "查看其余 " + (profile.goals.length - 2) + " 个目标"));
    profile.goals.forEach((goal, index) => {
      const plan = plans[goal.id], row = node("section", undefined, "goal-plan");
      const amount = value => money(value, goal.currency);
      const head = node("div", undefined, "section-heading");
      const percent = plan.progress == null ? "暂无比例" :
        plan.progress === "0.00" && goal.saved_amount !== "0.00" ? "<0.01%" :
        plan.progress === "100.00" && plan.status !== "reached" ? ">99.99%" :
        plan.progress.replace(/\.00$/, "") + "%";
      head.append(node("b", goal.name), node("strong", percent));
      row.append(head, node("p", "已存 " + amount(goal.saved_amount) + " / 目标 " + amount(goal.target_amount)));
      if (plan.progress != null) {
        const bar = node("progress");
        bar.max = 100;
        bar.value = Math.min(100, Number(plan.progress));
        bar.setAttribute("aria-label", goal.name + "完成比例");
        row.append(bar);
      }
      const forecast = plan.months ? "还需 " + grouped(plan.months_text) + " 个月" + (plan.projected_date ? " · 预计 " + plan.projected_date : "") :
        {reached:"已达成", unreachable:"月投入为零，无法达成"}[plan.status] || "信息不足，待补充";
      row.append(node("b", (plan.gap == null ? "" : "还差 " + amount(plan.gap) + " · ") + forecast));
      const status = {expired:"已过期", no_deposit:"截止前无存入日", on_track:"预计按期", shortfall:"投入不足", unknown:"待评估", reached:"已达成"};
      const due = goal.target_date ? " · " + goal.target_date + " 截止 · " + status[plan.due_status] : "";
      const minimum = plan.minimum_monthly && plan.months !== 0 ? " · 至少每月 " + amount(plan.minimum_monthly) : "";
      row.append(node("p", "月投入 " + amount(goal.monthly_contribution) + due + minimum,
        ["shortfall","expired","no_deposit"].includes(plan.due_status) ? "feedback warning" : "hint"));
      const actions = node("div", undefined, "actions");
      for (const label of ["分析这个目标", "调整月投入试算"]) {
        const button = node("button", label, "quiet");
        button.onclick = () => ask(goal, label === "调整月投入试算");
        actions.append(button);
      }
      row.append(actions);
      (index < 2 ? goals : more).append(row);
    });
    if (profile.goals.length > 2) goals.append(more);
    if (!profile.holdings.length) holdings.append(node("p", "还没有持仓，可在档案中添加资产与数量。", "empty"));
    else {
      const labels = node("div", undefined, "holding-row hint");
      for (const name of ["资产名称或代码", "数量", "单位成本"]) labels.append(node("span", name));
      holdings.append(labels);
    }
    for (const item of profile.holdings) {
      const row = node("div", undefined, "holding-row");
      const quantity = item.quantity?.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
      row.append(node("b", item.asset_code), node("span", grouped(quantity)), node("span", item.unit_cost == null ? item.currency + " 未填写" : money(item.unit_cost, item.currency)));
      holdings.append(row);
    }
  }
  async function load() {
    const ticket = ++sequence;
    $("dashboard-reload").hidden = true;
    try {
      const data = await api("/dashboard");
      if (ticket !== sequence) return;
      render(data);
      $("dashboard-content").hidden = false;
      say("dashboard-status", "");
    } catch (error) {
      if (ticket !== sequence) return;
      $("snapshot").textContent = "档案读取失败";
      $("dashboard-content").hidden = $("pending").hidden = true;
      $("dashboard-reload").hidden = false;
      say("dashboard-status", error.message, "error");
    }
  }
  $("dashboard-reload").addEventListener("click", load);
  return load;
}
