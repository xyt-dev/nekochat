import { batch, createSignal } from "solid-js";
import { errorMessage, type AdminApi, type ModelStats, type Quotas, type Stats, type Totals } from "./api";

const minute = 60_000;
const day = 1_440 * minute;
const presets = {
  "24h": { span: day, bucket: 15 * minute },
  "7d": { span: 7 * day, bucket: 60 * minute },
  "30d": { span: 30 * day, bucket: 360 * minute },
};

export type UsagePeriod = keyof typeof presets | "custom";
type RangeInput = { preset: UsagePeriod; from: string; to: string };

function localInput(time: number) {
  const offset = new Date(time).getTimezoneOffset() * minute;
  return new Date(time - offset).toISOString().slice(0, 16);
}

export function statsInterval({ preset, from, to }: RangeInput) {
  if (preset !== "custom") {
    const now = Date.now();
    const { span, bucket } = presets[preset];
    return { from_ms: now - span, to_ms: now, bucket_ms: bucket };
  }
  const start = new Date(from).getTime();
  const end = new Date(to).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || localInput(start) !== from || localInput(end) !== to) {
    throw new Error("请选择有效的本地时间。");
  }
  if (start < 0 || start >= end) throw new Error("开始时间须早于结束时间，且不早于 1970 年 1 月 1 日 UTC。");
  if (end - start > 366 * day) throw new Error("统计区间最长为 366 天。");
  const bucket = Math.ceil((end - start) / (1_200 * minute)) * minute;
  return { from_ms: start, to_ms: end, bucket_ms: bucket };
}

function emptyTotals(): Totals {
  return { requests: 0, cached_in: 0, uncached_in: 0, reasoning: 0, output: 0, cost_usd: null, unpriced_requests: 0 };
}

function add(target: Totals, source: Totals) {
  target.requests += source.requests;
  target.cached_in += source.cached_in;
  target.uncached_in += source.uncached_in;
  target.reasoning += source.reasoning;
  target.output += source.output;
  target.unpriced_requests += source.unpriced_requests;
  if (source.cost_usd !== null) target.cost_usd = (target.cost_usd ?? 0) + source.cost_usd;
}

export function summarize(models: ModelStats[]) {
  const totals = emptyTotals();
  const byProvider = new Map<string, { label: string; totals: Totals }>();
  for (const model of models) {
    let group = byProvider.get(model.provider);
    if (!group) {
      group = { label: model.provider_label, totals: emptyTotals() };
      byProvider.set(model.provider, group);
    }
    add(group.totals, model.totals);
    add(totals, model.totals);
  }
  return { totals, providers: [...byProvider.values()] };
}

export function createUsageMonitor(api: Pick<AdminApi, "stats" | "quotas">) {
  const now = Date.now();
  const [range, setRange] = createSignal<RangeInput>({ preset: "7d", from: localInput(now - 7 * day), to: localInput(now) });
  const [phase, setPhase] = createSignal<"editing" | "loading" | "ready" | "error">("editing");
  const [error, setError] = createSignal("");
  const [snapshot, setSnapshot] = createSignal<Stats>();
  const [quotas, setQuotas] = createSignal<Quotas>();
  const [quotaLoading, setQuotaLoading] = createSignal(false);
  const [quotaError, setQuotaError] = createSignal("");
  const [providers, setProviders] = createSignal<[string, string][]>([]);
  const [provider, setProvider] = createSignal("");
  const [selectedModel, setSelectedModel] = createSignal<ModelStats>();
  let revision = 0;

  // Retain the last filter choices for quotas while the next report is pending.
  // Only the matching, successfully applied interval may expose a report.
  const stats = () => phase() === "ready" ? snapshot() : undefined;
  const models = () => snapshot()?.models ?? [];

  function chooseProvider(key: string) {
    batch(() => {
      setProvider(key);
      setSelectedModel(undefined);
    });
  }

  function chooseModel(key: string) {
    setSelectedModel(models().find((item) => item.key === key && (!provider() || item.provider === provider())));
  }

  function reconcileFilters() {
    const names = new Map<string, string>();
    for (const item of models()) names.set(item.provider, item.provider_label);
    for (const item of quotas()?.providers ?? []) names.set(item.key, item.label);
    setProviders([...names]);
    const selected = selectedModel();
    if (provider() && !names.has(provider())) chooseProvider("");
    else if (selected) chooseModel(selected.key);
  }

  async function refreshStats() {
    if (phase() === "loading") return;
    const current = ++revision;
    setPhase("loading");
    setError("");
    try {
      const { from_ms, to_ms, bucket_ms } = statsInterval(range());
      const result = await api.stats(from_ms, to_ms, bucket_ms);
      if (current !== revision) return;
      batch(() => {
        setSnapshot(result);
        reconcileFilters();
        setPhase("ready");
      });
    } catch (failure) {
      if (current !== revision) return;
      setError(errorMessage(failure));
      setPhase("error");
    }
  }

  function updateRange(change: Partial<RangeInput>) {
    // Editing custom dates also supersedes any in-flight preset, before submit.
    revision++;
    return batch(() => {
      setRange((previous) => ({ ...previous, ...change }));
      setPhase("editing");
      setError("");
      if (range().preset !== "custom") return refreshStats();
    });
  }

  async function refreshQuotas() {
    if (quotaLoading()) return;
    setQuotaLoading(true);
    setQuotaError("");
    try {
      const result = await api.quotas();
      batch(() => {
        setQuotas(result);
        reconcileFilters();
      });
    } catch (failure) {
      batch(() => {
        setQuotas(undefined);
        setQuotaError(errorMessage(failure));
        reconcileFilters();
      });
    } finally {
      setQuotaLoading(false);
    }
  }

  return {
    range, updateRange, phase, stats, error, refreshStats, quotas, quotaLoading, quotaError, refreshQuotas,
    providers, provider, chooseProvider, models, selectedModel, chooseModel,
  };
}
