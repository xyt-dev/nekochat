import assert from "node:assert/strict";
import { test } from "bun:test";
import type { ModelStats, Quotas, Stats, Totals } from "../src/admin/api";
import { assetPage, matchingAssets } from "../src/admin/resourcePreview";
import { createUsageMonitor, statsInterval, summarize } from "../src/admin/usage";
import { chartBuckets } from "../src/admin/usagePlot";

function model(provider: string, cost: number | null): ModelStats {
  return {
    provider, provider_label: provider, upstream_id: "chat", model_label: "Chat",
    key: JSON.stringify([provider, "chat"]), points: [],
    totals: {
      requests: 1, cached_in: 5, uncached_in: 4, reasoning: 3, output: 2,
      cost_usd: cost, unpriced_requests: cost === null ? 1 : 0,
    },
  };
}

const empty: Totals = {
  requests: 0, cached_in: 0, uncached_in: 0, reasoning: 0, output: 0,
  cost_usd: null, unpriced_requests: 0,
};

function quotas(...keys: string[]): Quotas {
  return {
    as_of_ms: 100,
    providers: keys.map((key) => ({
      key, label: key, kind: "unknown", status: "unavailable", note: null, balance: null, models: [],
    })),
  };
}

test("a model refresh keeps a quota-only provider until it disappears from both sources", async () => {
  const original = model("one", 0);
  let current = original;
  let quota = quotas("one", "two");
  const monitor = createUsageMonitor({
    stats: async (from_ms, to_ms, bucket_ms) => ({ from_ms, to_ms, bucket_ms, totals: current.totals, models: [current] }),
    quotas: async () => quota,
  });
  await monitor.refreshStats();
  await monitor.refreshQuotas();
  monitor.chooseProvider("one");
  monitor.chooseModel(original.key);
  current = { ...original, model_label: "Renamed" };
  await monitor.refreshStats();
  assert.equal(monitor.selectedModel()?.model_label, "Renamed");
  current = model("two", null);
  await monitor.refreshStats();
  assert.equal(monitor.provider(), "one");
  assert.equal(monitor.selectedModel(), undefined);
  quota = quotas("two");
  await monitor.refreshQuotas();
  assert.equal(monitor.provider(), "");
  assert.deepEqual(monitor.providers(), [["two", "two"]]);
});

test("changing provider during refresh never applies a previous model with the same upstream ID", async () => {
  const first = model("one", 0);
  const second = model("two", 1);
  const monitor = createUsageMonitor({
    stats: async (from_ms, to_ms, bucket_ms) => ({
      from_ms, to_ms, bucket_ms, models: [first, second], totals: { ...first.totals, requests: 2, cost_usd: 1 },
    }),
    quotas: async () => quotas(),
  });
  await monitor.refreshStats();
  monitor.chooseModel(first.key);
  const refresh = monitor.refreshStats();
  monitor.chooseProvider("two");
  await refresh;
  assert.equal(monitor.provider(), "two");
  assert.equal(monitor.selectedModel(), undefined);
});

test("editing an unapplied custom interval invalidates an outstanding request and hides the old chart", async () => {
  const pending = Promise.withResolvers<Stats>();
  const monitor = createUsageMonitor({
    stats: async (from_ms, to_ms, bucket_ms) => bucket_ms === 900_000
      ? pending.promise
      : { from_ms, to_ms, bucket_ms, totals: empty, models: [] },
    quotas: async () => quotas(),
  });
  await monitor.refreshStats();
  assert.ok(monitor.stats());
  const old = monitor.updateRange({ preset: "24h" });
  monitor.updateRange({ preset: "custom", from: "2026-03-01T11:00", to: "2026-03-01T11:30" });
  pending.resolve({ from_ms: 0, to_ms: 86_400_000, bucket_ms: 900_000, totals: empty, models: [] });
  await old;
  assert.equal(monitor.stats(), undefined);
  assert.equal(monitor.phase(), "editing");
  await monitor.refreshStats();
  assert.equal(monitor.stats()?.to_ms, new Date(2026, 2, 1, 11, 30).getTime());
  monitor.updateRange({ from: "2026-03-01T11:45" });
  assert.equal(monitor.stats(), undefined);
  await monitor.refreshStats();
  assert.equal(monitor.phase(), "error");
  assert.equal(monitor.stats(), undefined);
});

test("late failures cannot replace a newer successful preset", async () => {
  const pending = Promise.withResolvers<Stats>();
  const monitor = createUsageMonitor({
    stats: async (from_ms, to_ms, bucket_ms) => bucket_ms === 900_000
      ? pending.promise
      : { from_ms, to_ms, bucket_ms, totals: empty, models: [] },
    quotas: async () => quotas(),
  });
  const old = monitor.updateRange({ preset: "24h" });
  await monitor.updateRange({ preset: "30d" });
  pending.reject(new Error("late failure"));
  await old;
  const stats = monitor.stats();
  assert.ok(stats);
  assert.equal(stats.to_ms - stats.from_ms, 2_592_000_000);
  assert.equal(stats.bucket_ms, 21_600_000);
  assert.equal(monitor.error(), "");
});

test("custom ranges reject invalid, reversed, pre-epoch and overlong spans before fetching", () => {
  for (const [from, to] of [
    ["", "2026-07-01T01:00"], ["2026-03-01T00:00", "2026-03-01T00:00"],
    ["1960-01-01T00:00", "1960-01-02T00:00"], ["2024-01-01T00:00", "2026-01-01T00:00"],
  ]) assert.throws(() => statsInterval({ preset: "custom", from, to }));
  const range = statsInterval({ preset: "custom", from: "2026-03-01T11:00", to: "2026-03-01T11:01" });
  assert.equal(range.bucket_ms, 60_000);
  assert.equal(range.to_ms - range.from_ms, 60_000);
});

test("partial totals retain priced zero, unknown-only subtotals and non-overlapping token categories", () => {
  const unpriced = model("one", null);
  const free = model("two", 0);
  const summary = summarize([unpriced, free]);
  assert.deepEqual(summary.totals, {
    requests: 2, cached_in: 10, uncached_in: 8, reasoning: 6, output: 4,
    cost_usd: 0, unpriced_requests: 1,
  });
  assert.equal(summary.providers[0].totals.cost_usd, null);
  assert.equal(summary.providers[1].totals.cost_usd, 0);
  assert.equal(summarize([]).totals.cost_usd, null);
});

test("sparse model buckets clip the first interval, fill gaps and omit a point on the exclusive end", () => {
  const grid = chartBuckets({ from_ms: 11, to_ms: 40, bucket_ms: 10 });
  assert.deepEqual([...grid.values([{ at_ms: 10, value: 3 }, { at_ms: 30, value: 7 }, { at_ms: 40, value: 9 }])], [3, 0, 7]);
  assert.equal(grid.start(0), 11);
  assert.equal(grid.end(0), 20);
  assert.equal(grid.indexAt(1), 2);
  assert.equal(grid.indexAt(0.5), 1);
});

test("an aligned inclusive search end gets its own point, not an extra full bucket", () => {
  const grid = chartBuckets({ from_ms: 11, to_ms: 40, bucket_ms: 10, inclusiveEnd: true });
  assert.deepEqual([...grid.values([{ at_ms: 40, value: 12 }])], [0, 0, 0, 12]);
  const last = grid.indexAt(1);
  assert.equal(grid.start(last), 40);
  assert.equal(grid.end(last), 40);
  assert.equal(grid.position(last), 1);
  const single = chartBuckets({ from_ms: 11, to_ms: 11, bucket_ms: 10, inclusiveEnd: true });
  assert.equal(single.position(0), 0.5);
  assert.deepEqual([...single.values([{ at_ms: 10, value: 1 }])], [1]);
});

test("asset search on a later page shows remaining matches even when the pack shrinks", () => {
  const assets = Array.from({ length: 25 }, (_, id) => ({ id: String(id), name: `Cat-${id}`, url: `/api/resources/cat/${id}` }));
  assert.deepEqual(assetPage(assets, 1).items, [assets[24]]);
  const filtered = matchingAssets(assets, "  cAT-2  ");
  const page = assetPage(filtered, 1);
  assert.equal(page.index, 0);
  assert.deepEqual(page.items.map((item) => item.id), ["2", "20", "21", "22", "23", "24"]);
  assert.deepEqual(assetPage(matchingAssets(assets, "dog"), 1).items, []);
});
