import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import type { ModelStats, Stats, Totals } from "./api";
import { chartBuckets } from "./usagePlot";
import "./usage.css";

export type TokenMetric = "total" | "cached_in" | "uncached_in" | "reasoning" | "output";
export const metricLabels: Record<TokenMetric, string> = {
  total: "总 token", cached_in: "缓存输入", uncached_in: "无缓存输入", reasoning: "思考", output: "输出（不含思考）",
};
export function tokens(value: Pick<Totals, Exclude<TokenMetric, "total">>, metric: TokenMetric) {
  return metric === "total" ? value.cached_in + value.uncached_in + value.reasoning + value.output : value[metric];
}

export function modelColor(key: string) {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index++) hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  return `color-mix(in srgb, hsl(${(hash >>> 0) % 360} 56% 51%) 78%, var(--nk-text))`;
}

export interface ChartSeries {
  key: string;
  label: string;
  detail?: string;
  points: { at_ms: number; value: number }[];
}

interface ChartProps {
  from_ms: number;
  to_ms: number;
  bucket_ms: number;
  inclusiveEnd?: boolean;
  series: ChartSeries[];
  metricLabel: string;
  label: string;
}

const shortTime = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});
const axisNumber = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 2 });
const number = new Intl.NumberFormat("zh-CN");

function plotData(props: ChartProps) {
  const grid = chartBuckets(props);
  let maximum = 1;
  const lines = props.series.map(({ key, label, detail, points }) => {
    const values = grid.values(points);
    for (const value of values) maximum = Math.max(maximum, value);
    return { label, detail, color: modelColor(key), values };
  });
  const step = Math.ceil(maximum / 4);
  const ticks = Math.ceil(maximum / step);
  const ceiling = ticks * step;
  const minutes = props.bucket_ms / 60_000;
  const duration = minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
  return { grid, lines, ticks, step, ceiling, duration, metric: props.metricLabel };
}

/** Keep the paths and axis static while the cursor moves. The SVG scales with its container. */
function Trend(props: { chart: ChartProps }) {
  const { grid, lines, ceiling, ticks, step, duration, metric } = plotData(props.chart);
  const helpId = createUniqueId();
  const [cursor, setCursor] = createSignal<number | null>(null);
  const readout = createMemo(() => {
    const index = cursor();
    if (index === null) return;
    const start = grid.start(index);
    const end = grid.end(index);
    const closed = props.chart.inclusiveEnd && index === grid.count - 1;
    const interval = start === end ? shortTime.format(start)
      : `${shortTime.format(start)} – ${shortTime.format(end)}（${closed ? "含" : "不含"}结束）`;
    let description = interval;
    const values = lines.map((line) => {
      const value = number.format(line.values[index]);
      description += `，${line.label} ${value}`;
      return value;
    });
    return { interval, values, description, left: `${grid.position(index) * 100}%` };
  });

  function path(values: Float64Array) {
    let d = "";
    for (let index = 0; index < values.length; index++) {
      // A run of empty buckets only needs its first and last vertices.
      if (values[index] === 0 && values[index - 1] === 0 && values[index + 1] === 0) continue;
      const x = (grid.position(index) * 1000).toFixed(2);
      const y = ((1 - values[index] / ceiling) * 200).toFixed(2);
      d += `${index ? "L" : "M"}${x} ${y}`;
    }
    return d;
  }

  function pointAt(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    const bounds = event.currentTarget.getBoundingClientRect();
    setCursor(grid.indexAt((event.clientX - bounds.left) / bounds.width));
  }

  function keyDown(event: KeyboardEvent) {
    const current = cursor() ?? 0;
    switch (event.key) {
      case "ArrowLeft": case "ArrowDown": setCursor(Math.max(0, current - 1)); break;
      case "ArrowRight": case "ArrowUp": setCursor(Math.min(grid.count - 1, current + 1)); break;
      case "Home": setCursor(0); break;
      case "End": setCursor(grid.count - 1); break;
      case "Escape": setCursor(null); break;
      default: return;
    }
    event.preventDefault();
  }

  return (
    <figure class="admin-chart usage-trend">
      <figcaption>
        <span>{metric} · 每 {duration}</span>
        <span class="admin-note">{readout()?.interval ?? "本地时间 · 无调用的时段按 0 显示"}</span>
      </figcaption>
      <div class="usage-plot">
        <div class="usage-axis" aria-hidden="true">
          <For each={Array.from({ length: ticks + 1 }, (_, tick) => ceiling - tick * step)}>
            {(value) => <span>{axisNumber.format(value)}</span>}
          </For>
        </div>
        <div class="usage-graph" tabIndex={0} role="slider" aria-label={props.chart.label} aria-describedby={helpId}
          aria-valuemin={1} aria-valuemax={grid.count} aria-valuenow={(cursor() ?? 0) + 1}
          aria-valuetext={readout()?.description}
          onPointerDown={pointAt} onPointerMove={pointAt} onPointerCancel={() => setCursor(null)}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse" && document.activeElement !== event.currentTarget) setCursor(null);
          }}
          onFocus={() => setCursor((index) => index ?? 0)} onBlur={() => setCursor(null)} onKeyDown={keyDown}>
          <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true" fill="none">
            <For each={Array.from({ length: ticks + 1 }, (_, tick) => tick * 200 / ticks)}>
              {(y) => <line x1="0" x2="1000" y1={y} y2={y} stroke="var(--nk-border)" vector-effect="non-scaling-stroke" />}
            </For>
            <Show when={grid.count > 1}>
              <For each={lines}>{(line) => (
                <path d={path(line.values)} stroke={line.color} stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
              )}</For>
            </Show>
          </svg>
          <Show when={grid.count === 1}>
            <For each={lines}>{(line) => (
              <span class="usage-point" style={{ background: line.color, bottom: `${line.values[0] / ceiling * 100}%` }} />
            )}</For>
          </Show>
          <Show when={readout()}>{(value) => <span class="usage-cursor" style={{ left: value().left }} />}</Show>
        </div>
        <div class="usage-timeline" aria-hidden="true">
          <For each={[0, 1, 2, 3]}>{(tick) => (
            <span>{shortTime.format(props.chart.from_ms + (props.chart.to_ms - props.chart.from_ms) * tick / 3)}</span>
          )}</For>
        </div>
      </div>
      <ul class="admin-legend">
        <For each={lines}>{(line, i) => (
          <li>
            <span class="admin-color-dot" style={{ background: line.color }} />
            {line.label}
            <Show when={line.detail}><small>{line.detail}</small></Show>
            <strong>{readout()?.values[i()]}</strong>
          </li>
        )}</For>
      </ul>
      <p class="admin-note" id={helpId}>悬停或轻触查看数值。聚焦后用 ← → 切换时段，Home / End 跳至首尾。</p>
    </figure>
  );
}

export function UsageLineChart(props: ChartProps) {
  // Remount the plot and its cursor together when the metric, series or interval changes.
  const snapshot = createMemo(() => ({ ...props }));
  return <Show when={snapshot()} keyed>{(chart) => <Trend chart={chart} />}</Show>;
}

export function TokenChart(props: { stats: Stats; models: ModelStats[]; metric: TokenMetric }) {
  const series = createMemo(() => props.models.map((model) => ({
    key: model.key, label: model.model_label, detail: `${model.provider} / ${model.upstream_id}`,
    points: model.points.map((point) => ({ at_ms: point.at_ms, value: tokens(point, props.metric) })),
  })));
  return (
    <UsageLineChart from_ms={props.stats.from_ms} to_ms={props.stats.to_ms} bucket_ms={props.stats.bucket_ms}
      series={series()} metricLabel={metricLabels[props.metric]} label={`各模型${metricLabels[props.metric]}时间图`} />
  );
}
