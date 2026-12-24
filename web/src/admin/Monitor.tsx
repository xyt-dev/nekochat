import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import type { AdminApi, ModelStats, ProviderQuota, Totals } from "./api";
import { metricLabels, modelColor, TokenChart, tokens, type TokenMetric } from "./TokenChart";
import { createUsageMonitor, summarize, type UsagePeriod } from "./usage";

const amount = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const localTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", hour12: false });
const windowNames = { "5h": "近 5 小时", "7d": "近 7 天", "30d": "近 30 天" };
const statusLabels = { ok: "已获取", error: "获取失败", unavailable: "不可用" };

function usd(value: number | null, qualifier?: string) {
  if (value === null) return "未知";
  const display = value > 0 && value < 0.00000001 ? "< $0.00000001" : `$${amount.format(value)}`;
  return qualifier ? `${display}（${qualifier}）` : display;
}

function Summary(props: { totals: Totals }) {
  return (
    <dl class="usage-summary">
      <div>
        <dt>请求数</dt>
        <dd>{props.totals.requests.toLocaleString()}</dd>
      </div>
      <div>
        <dt>总 token</dt>
        <dd>{tokens(props.totals, "total").toLocaleString()}</dd>
      </div>
      <div>
        <dt>{props.totals.unpriced_requests && props.totals.cost_usd !== null ? "部分花费" : "已记录花费"} · USD</dt>
        <dd>{usd(props.totals.cost_usd)}</dd>
        <dd class="admin-note">未定价请求 {props.totals.unpriced_requests.toLocaleString()}</dd>
      </div>
    </dl>
  );
}

function TotalCells(props: { value: Totals }) {
  return <>
    <td>{props.value.requests.toLocaleString()}</td>
    <td>{props.value.cached_in.toLocaleString()}</td>
    <td>{props.value.uncached_in.toLocaleString()}</td>
    <td>{props.value.reasoning.toLocaleString()}</td>
    <td>{props.value.output.toLocaleString()}</td>
    <td>{usd(props.value.cost_usd, props.value.unpriced_requests ? "部分" : undefined)}</td>
    <td>{props.value.unpriced_requests.toLocaleString()}</td>
  </>;
}

function QuotaCard(props: { provider: ProviderQuota; model?: ModelStats }) {
  const entries = createMemo(() => {
    const selected = props.model;
    return selected ? props.provider.models.filter((entry) => entry.upstream_id === selected.upstream_id) : props.provider.models;
  });
  return (
    <article class="admin-card usage-quota">
      <div class="usage-heading">
        <h3>{props.provider.label}</h3>
        <span class="admin-badge">{statusLabels[props.provider.status]}</span>
      </div>
      <Show when={props.provider.note}><p class="admin-note">{props.provider.note}</p></Show>
      <Show when={props.provider.balance} keyed>{(balance) => <>
        <p class="admin-note">账户{balance.available ? "可用" : "不可用"} · 按原币种列示，不折算</p>
        <div class="admin-table-scroll" tabIndex={0} role="region" aria-label={`${props.provider.label} 余额`}>
          <table class="admin-table" aria-label="账户余额">
            <thead>
              <tr>
                <th scope="col">币种</th><th scope="col">总余额</th>
                <th scope="col">赠送余额</th><th scope="col">充值余额</th>
              </tr>
            </thead>
            <tbody>
              <For each={balance.balances} fallback={<tr><td colspan="4">余额未知</td></tr>}>
                {(row) => (
                  <tr>
                    <th scope="row">{row.currency}</th>
                    <td>{row.total}</td><td>{row.granted}</td><td>{row.topped_up}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </>}</Show>
      <Show when={props.provider.kind === "opencode_go" && entries().length}>
        <p class="admin-note">本机估算，不含其他客户端。有未知请求时，剩余额度仅为上界。</p>
      </Show>
      <For each={entries()}>{(entry) => (
        <div class="admin-quota-model">
          <h4>{entry.model_label} <small class="admin-note mono">{entry.upstream_id}</small></h4>
          <div class="admin-table-scroll" tabIndex={0} role="region" aria-label={`${entry.model_label} 本机额度估算`}>
            <table class="admin-table" aria-label="滚动额度（USD）">
              <thead>
                <tr>
                  <th scope="col">滚动窗口</th><th scope="col">限额 USD</th><th scope="col">已用 USD</th>
                  <th scope="col">估算剩余 USD</th><th scope="col">未知请求</th>
                </tr>
              </thead>
              <tbody>
                <For each={entry.windows}>{(window) => (
                  <tr>
                    <th scope="row">{windowNames[window.name]}</th>
                    <td>{usd(window.limit_usd)}</td>
                    <td>{usd(window.used_usd, window.unknown_requests ? "部分" : undefined)}</td>
                    <td>{usd(window.remaining_usd, window.unknown_requests ? "上界" : undefined)}</td>
                    <td>{window.unknown_requests.toLocaleString()}</td>
                  </tr>
                )}</For>
              </tbody>
            </table>
          </div>
        </div>
      )}</For>
      <Show when={!props.provider.balance && !entries().length}>
        <p class="admin-note">{props.model ? "该模型的额度未知。" : "余额与额度未知。"}</p>
      </Show>
    </article>
  );
}

export function Monitor(props: { api: AdminApi }) {
  const report = createUsageMonitor(props.api);
  const [metric, setMetric] = createSignal<TokenMetric>("total");
  const modelOptions = createMemo(() => {
    const key = report.provider();
    return key ? report.models().filter((item) => item.provider === key) : report.models();
  });
  const filtered = createMemo(() => {
    const selected = report.selectedModel();
    return selected ? [selected] : modelOptions();
  });
  const summary = createMemo(() => summarize(filtered()));
  const quotas = createMemo(() => {
    const key = report.selectedModel()?.provider ?? report.provider();
    const entries = report.quotas()?.providers ?? [];
    return key ? entries.filter((item) => item.key === key) : entries;
  });

  onMount(() => {
    void report.refreshStats();
    void report.refreshQuotas();
  });

  return (
    <div class="usage-dashboard">
      <section class="admin-card usage-overview" aria-labelledby="monitor-title">
        <h2 id="monitor-title">调用概览</h2>
        <p class="admin-note">按实际调用统计，包含已下架、删除或改名的模型。</p>
        <form class="usage-filters" onSubmit={(event) => { event.preventDefault(); void report.refreshStats(); }}>
          <label>
            统计区间
            <select name="stats-range" value={report.range().preset}
              onChange={(event) => void report.updateRange({ preset: event.currentTarget.value as UsagePeriod })}>
              <option value="24h">最近 24 小时</option>
              <option value="7d">最近 7 天</option>
              <option value="30d">最近 30 天</option>
              <option value="custom">自定义</option>
            </select>
          </label>
          <label>
            提供商
            <select name="stats-provider" value={report.provider()} onChange={(event) => report.chooseProvider(event.currentTarget.value)}>
              <option value="" selected={!report.provider()}>全部提供商</option>
              <For each={report.providers()}>{([key, label]) => (
                <option value={key} selected={report.provider() === key}>{label === key ? label : `${label} · ${key}`}</option>
              )}</For>
            </select>
          </label>
          <label class="usage-model-filter">
            模型
            <select name="stats-model" value={report.selectedModel()?.key ?? ""}
              onChange={(event) => report.chooseModel(event.currentTarget.value)}>
              <option value="" selected={!report.selectedModel()}>全部模型</option>
              <For each={modelOptions()}>{(item) => (
                <option value={item.key} selected={report.selectedModel()?.key === item.key}>
                  {item.model_label} · {item.provider} / {item.upstream_id}
                </option>
              )}</For>
            </select>
          </label>
          <Show when={report.range().preset === "custom"}>
            <label class="usage-date">
              开始（本地时间）
              <input name="stats-from" type="datetime-local" required value={report.range().from}
                onInput={(event) => report.updateRange({ from: event.currentTarget.value })} />
            </label>
            <label class="usage-date">
              结束（不含，本地时间）
              <input name="stats-to" type="datetime-local" required value={report.range().to}
                onInput={(event) => report.updateRange({ to: event.currentTarget.value })} />
            </label>
          </Show>
          <button type="submit" disabled={report.phase() === "loading"}>
            {report.phase() === "loading" ? "加载中…" : report.phase() === "editing" ? "应用区间" : report.phase() === "error" ? "重试统计" : "刷新统计"}
          </button>
        </form>
        <Show when={report.error()}><p role="alert" class="admin-error">{report.error()}</p></Show>
        <Show when={report.phase() === "editing"}><p role="status" class="admin-note">应用区间后更新统计和模型选项。</p></Show>
        <Show when={report.phase() === "loading"}><p role="status" class="admin-note">正在加载统计…</p></Show>
        <Show when={report.stats()} keyed>{(data) => <>
          <p class="admin-note usage-interval">{localTime.format(data.from_ms)} – {localTime.format(data.to_ms)}（本地时间，不含结束）</p>
          <Summary totals={summary().totals} />
          <Show when={filtered().length} fallback={<p class="admin-empty">当前区间和筛选条件下没有调用记录，花费未知。</p>}>
            <div class="usage-heading">
              <h3>用量趋势</h3>
              <label>
                图表指标
                <select name="token-metric" value={metric()} onChange={(event) => setMetric(event.currentTarget.value as TokenMetric)}>
                  <For each={Object.entries(metricLabels)}>{([key, label]) => (
                    <option value={key} selected={key === metric()}>{label}</option>
                  )}</For>
                </select>
              </label>
            </div>
            <TokenChart stats={data} models={filtered()} metric={metric()} />
          </Show>
        </>}</Show>
      </section>

      <Show when={report.stats() && filtered().length}>
        <section class="admin-card" aria-labelledby="usage-detail-title">
          <h2 id="usage-detail-title">用量明细</h2>
          <p class="admin-note">输入、思考和输出以 token 计，输出不含思考。未定价请求不计入已知花费。</p>
          <div class="admin-table-scroll" tabIndex={0} role="region" aria-label="模型和提供商用量明细">
            <table class="admin-table" aria-label="模型和提供商汇总">
              <thead>
                <tr>
                  <th scope="col">提供商 / 模型</th><th scope="col">请求</th><th scope="col">缓存输入</th>
                  <th scope="col">无缓存输入</th><th scope="col">思考</th><th scope="col">输出</th>
                  <th scope="col">花费 USD</th><th scope="col">未定价请求</th>
                </tr>
              </thead>
              <tbody>
                <For each={filtered()}>{(item) => (
                  <tr>
                    <th scope="row">
                      <span class="admin-color-dot" style={{ background: modelColor(item.key) }} />{item.model_label}
                      <small class="admin-table-sub">{item.provider} / {item.upstream_id}</small>
                    </th>
                    <TotalCells value={item.totals} />
                  </tr>
                )}</For>
                <For each={summary().providers}>{(item) => (
                  <tr class="admin-subtotal"><th scope="row">{item.label} 小计</th><TotalCells value={item.totals} /></tr>
                )}</For>
              </tbody>
              <tfoot>
                <tr><th scope="row">筛选后合计</th><TotalCells value={summary().totals} /></tr>
              </tfoot>
            </table>
          </div>
          <details>
            <summary>统计口径</summary>
            <p class="admin-note">总 token = 缓存输入 + 无缓存输入 + 思考 + 输出。花费采用调用时记录的美元金额，不按当前单价重算，也不按 token 分类分摊。未知不等于零。</p>
          </details>
        </section>
      </Show>

      <section class="usage-allowances" aria-labelledby="quota-title" aria-busy={report.quotaLoading()}>
        <div class="admin-section-heading">
          <div>
            <h2 id="quota-title">余额与滚动额度</h2>
            <p class="admin-note">跟随提供商和模型筛选，不受统计区间影响。</p>
            <Show when={report.quotas()}>{(data) => (
              <p class="admin-note">查询于 {localTime.format(data().as_of_ms)}</p>
            )}</Show>
          </div>
          <button type="button" disabled={report.quotaLoading()} onClick={() => void report.refreshQuotas()}>
            {report.quotaLoading() ? "查询中…" : "刷新额度"}
          </button>
        </div>
        <p class="admin-note">
          ChatGPT 订阅使用套餐或点数，不能按 API 单价估算余额。{" "}
          <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">管理 ChatGPT 用量</a>
        </p>
        <Show when={report.quotaError()}><p role="alert" class="admin-error">{report.quotaError()}</p></Show>
        <Show when={report.quotas()}>
          <div class="admin-card-list">
            <For each={quotas()} fallback={<p class="admin-empty">当前筛选条件下没有额度数据。</p>}>
              {(item) => <QuotaCard provider={item} model={report.selectedModel()} />}
            </For>
          </div>
        </Show>
      </section>
    </div>
  );
}
