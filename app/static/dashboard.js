"use strict";

// 金额为后端十进制文本。仅插入分组符，不经浮点数转换。
function grouped(value) {
  if (value == null) return "未填写";
  const [whole, fraction] = value.split(".");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? "." + fraction : "");
}

function dashboardView({$, api, node, say, time, icon}) {
  let sequence = 0;
  function render({profile, pending_count, monthly_balance, budget_total, savings_percent}) {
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
    for (const goal of profile.goals) {
      const row = node("div", undefined, "data-row");
      const title = node("div");
      title.append(node("b", goal.name), node("p", goal.target_date ? "目标日期 · " + goal.target_date : "日期未填写"));
      row.append(icon("flag"), title, node("b", goal.target_amount == null ? goal.currency + " 未填写" : money(goal.target_amount, goal.currency)));
      goals.append(row);
    }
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
