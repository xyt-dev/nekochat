import { createSignal, onCleanup, type Accessor } from "solid-js";
import type { AdminApi, SearchUsage, SearchUsageDashboard } from "./api";

export function searchCost(cost: SearchUsage["cost"]) {
  if (!cost || !Number.isFinite(cost.amount) || cost.amount < 0) return "费用未知";
  return `${cost.amount.toLocaleString(undefined, { maximumSignificantDigits: 12 })} ${cost.currency}`;
}

export interface SearchUsageState {
  hours: Accessor<number>;
  dashboard: Accessor<SearchUsageDashboard | undefined>;
  loading: Accessor<boolean>;
  error: Accessor<string>;
  load(hours?: number): Promise<void>;
}

export function createSearchUsage(api: Pick<AdminApi, "searchUsage">): SearchUsageState {
  const [hours, setHours] = createSignal(24);
  const [dashboard, setDashboard] = createSignal<SearchUsageDashboard>();
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  let active: AbortController | undefined;
  onCleanup(() => active?.abort());

  async function load(range = hours()) {
    active?.abort();
    active = new AbortController();
    const { signal } = active;
    setDashboard(undefined);
    setHours(range);
    setLoading(true);
    setError("");
    try {
      const end = Date.now();
      const data = await api.searchUsage(end - range * 3_600_000, end, signal);
      if (!signal.aborted) setDashboard(data);
    } catch {
      if (!signal.aborted) setError("无法读取该时段的用量，请刷新用量。");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }
  return { dashboard, hours, loading, error, load };
}
