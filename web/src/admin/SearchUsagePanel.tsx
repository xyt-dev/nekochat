import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import type { ListedModel, SearchService, SearchUsage } from "./api";
import { metricLabels, tokens, UsageLineChart, type TokenMetric } from "./TokenChart";
import { searchCost, type SearchUsageState } from "./searchUsage";

type SearchMetric = "attempts" | TokenMetric;
const labels: Record<SearchMetric, string> = { attempts: "尝试次数", ...metricLabels };
const statuses: Record<string, string> = { complete: "成功", error: "失败", cancelled: "已取消" };

export function UsageDetails(props: { usage: SearchUsage }) {
  return (
    <div class="admin-search-usage-detail">
      <strong>{searchCost(props.usage.cost)}</strong>
      <Show when={props.usage.elapsed_ms != null}><span>耗时 {props.usage.elapsed_ms} ms</span></Show>
      <span>
        已知请求 {props.usage.requests} · 缓存输入 {props.usage.cached_in} · 非缓存输入 {props.usage.uncached_in}
        {" "}· 输出（不含思考）{props.usage.output} · 思考 {props.usage.reasoning}
      </span>
    </div>
  );
}

export function SearchUsagePanel(props: { usage: SearchUsageState; services: SearchService[]; models: ListedModel[] }) {
  const { usage } = props;
  const [details, setDetails] = createSignal(false);
  const [metric, setMetric] = createSignal<SearchMetric>("attempts");
  const names = createMemo(() => {
    const labels = new Map(props.services.map((item) => [item.id, item.name]));
    for (const model of props.models) labels.set(`helper:${model.id}`, `辅助模型 · ${model.display_name} · ${model.provider}`);
    return labels;
  });
  function usageName(id: string) {
    return names().get(id) ?? (id.startsWith("helper:") ? `辅助模型 · ${id.slice(7)}` : id);
  }
  onMount(() => void usage.load());

  const series = createMemo(() => {
    const data = usage.dashboard();
    if (details() || !data) return [];
    const selected = metric();
    return data.services.map((service) => ({
      key: service.service_id,
      label: usageName(service.service_id),
      points: service.points.map((point) => ({
        at_ms: point.at_ms,
        value: selected === "attempts" ? point.attempts : tokens(point, selected),
      })),
    }));
  });

  return (
    <section class="admin-card admin-search-dashboard" aria-labelledby="search-usage-title" aria-busy={usage.loading()}>
      <div class="admin-section-heading">
        <div>
          <h2 id="search-usage-title">搜索用量</h2>
          <p class="admin-note">引擎与辅助模型分别记录，不重复计入聊天用量。不同币种分开统计，未知费用不计为零。</p>
        </div>
        <div class="admin-actions">
          <label>
            时间范围
            <select name="search-usage-range" value={String(usage.hours())}
              onChange={(event) => void usage.load(Number(event.currentTarget.value))}>
              <option value="24">近 24 小时</option>
              <option value="168">近 7 天</option>
              <option value="720">近 30 天</option>
            </select>
          </label>
          <button type="button" disabled={usage.loading()} onClick={() => void usage.load()}>
            {usage.loading() ? "读取中…" : "刷新用量"}
          </button>
        </div>
      </div>
      <Show when={usage.error()}><p class="admin-error" role="alert">{usage.error()}</p></Show>
      <Show when={usage.dashboard()}>{(data) => <>
        <p class="admin-note">
          {new Date(data().from_ms).toLocaleString()} – {new Date(data().to_ms).toLocaleString()}（本地时间，含首尾）
        </p>
        <div class="admin-search-costs" aria-label="完整区间搜索用量">
          <span class="admin-badge">尝试 {data().totals.attempts.toLocaleString()}</span>
          <span class="admin-badge">已知请求 {data().totals.requests.toLocaleString()}</span>
          <span class="admin-badge">已知 token {tokens(data().totals, "total").toLocaleString()}</span>
          <For each={data().totals.known_costs}>{(cost) => (
            <span class="admin-badge">已知费用 {searchCost(cost)}</span>
          )}</For>
          <span class="admin-note">费用未知 {data().totals.unknown_costs.toLocaleString()} 条</span>
        </div>
        <div class="admin-toolbar admin-search-usage-controls">
          <div class="admin-actions" role="group" aria-label="搜索用量显示方式">
            <button type="button" classList={{ primary: !details() }} aria-pressed={!details()} onClick={() => setDetails(false)}>
              折线图
            </button>
            <button type="button" classList={{ primary: details() }} aria-pressed={details()} onClick={() => setDetails(true)}>
              最新明细
            </button>
          </div>
          <Show when={!details()}>
            <label>
              图表指标
              <select name="search-usage-metric" value={metric()}
                onChange={(event) => setMetric(event.currentTarget.value as SearchMetric)}>
                <For each={Object.entries(labels)}>{([key, label]) => <option value={key}>{label}</option>}</For>
              </select>
            </label>
          </Show>
        </div>
        <Show when={details()} fallback={
          <Show when={data().totals.attempts > 0} fallback={<p class="admin-empty">此时段没有搜索尝试。</p>}>
            <UsageLineChart from_ms={data().from_ms} to_ms={data().to_ms} bucket_ms={data().bucket_ms} inclusiveEnd
              series={series()} metricLabel={labels[metric()]} label={`各引擎与辅助模型${labels[metric()]}时间图`} />
          </Show>
        }>
          <p class="admin-note">从新到旧，最多 100 条。合计和折线图覆盖完整时段。</p>
          <div class="admin-search-records">
            <For each={data().records} fallback={<p class="admin-empty">此时段没有搜索记录。</p>}>{(record) => (
              <article class="admin-search-record">
                <div>
                  <strong>{usageName(record.service_id)}</strong>
                  <span class="admin-badge">{statuses[record.status] ?? record.status}</span>
                  <small>{new Date(record.at_ms).toLocaleString()}</small>
                </div>
                <Show when={record.usage} fallback={<p class="admin-note">未提供用量，费用未知。</p>}>
                  {(value) => <UsageDetails usage={value()} />}
                </Show>
              </article>
            )}</For>
          </div>
        </Show>
        <details>
          <summary>统计口径与隐私</summary>
          <p class="admin-note">尝试包含成功、失败和取消。只汇总上游提供的请求与 token；缺失不代表零用量。</p>
          <p class="admin-note">总 token = 缓存输入 + 非缓存输入 + 输出（不含思考）+ 思考。</p>
          <p class="admin-note">用量记录不含搜索问题、来源链接或用户信息。</p>
        </details>
      </>}</Show>
    </section>
  );
}
