import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import { createRoot } from "solid-js";
import type { AdminApi, SearchConnection, SearchResponse, SearchService, SearchUsageDashboard } from "../src/admin/api";
import { createServiceDraft } from "../src/admin/searchDrafts";
import { createSearchSettings } from "../src/admin/searchSettings";
import { searchCost } from "../src/admin/searchUsage";

const saved: SearchConnection = {
  enabled: true, base_url: "https://search.invalid", timeout_secs: 45, max_calls_per_turn: 4,
  max_results: 7, has_access_token: true, has_admin_token: true,
};
const service: SearchService = {
  id: "a", name: "新闻", kind: "gpt", enabled: true, auth_mode: "api_key", model: "gpt-5",
  has_api_key: true, connected: true, supports_fetch: true,
};
const result: SearchResponse = {
  query: "公开问题", sources: [], retrieved_at_ms: 123,
  usage: { requests: 1, cached_in: 0, uncached_in: 10, reasoning: 5, output: 3, cost: null },
};
function emptyRange(from_ms: number, to_ms: number): SearchUsageDashboard {
  return {
    from_ms, to_ms, bucket_ms: 900_000, services: [], records: [],
    totals: { attempts: 0, requests: 0, cached_in: 0, uncached_in: 0, output: 0, reasoning: 0, known_costs: [], unknown_costs: 0 },
  };
}

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});
function settings(api: Partial<AdminApi>) {
  return createRoot((end) => {
    dispose = end;
    return createSearchSettings({
      searchConnection: async () => saved,
      searchServices: async () => [service],
      ...api,
    } as AdminApi);
  });
}

test("reloading discards both pending token replacement and deletion, even if the read fails", async () => {
  let offline = false;
  const page = settings({ searchConnection: async () => {
    if (offline) throw new Error("offline");
    return saved;
  } });
  await page.reload();
  const form = page.connection()!;
  form.update({ enabled: false, access_token: "draft", clear_admin_token: true });
  assert.ok(form.dirty());
  offline = true;
  await page.reload();
  assert.equal(page.connection(), undefined);
  assert.equal(form.value().access_token, "");
  assert.equal(form.value().clear_admin_token, false);
  assert.deepEqual(page.services(), []);
  offline = false;
  await page.reload();
  const restored = page.connection()!;
  assert.equal(restored.dirty(), false);
  assert.equal(restored.value().access_token, "");
  assert.equal(restored.value().clear_admin_token, false);
  restored.update({ admin_token: "   ", access_token: "\t", timeout_secs: "30" });
  assert.deepEqual(restored.payload(), {
    enabled: true, base_url: "https://search.invalid", timeout_secs: 30, max_calls_per_turn: 4,
    max_results: 7, clear_access_token: false, clear_admin_token: false,
  });
});

test("clearing a token erases its typed value and requires a disabled connection", async () => {
  const page = settings({});
  await page.reload();
  const form = page.connection()!;
  form.update({ admin_token: "replace", access_token: "old draft" });
  form.update({ clear_access_token: true });
  assert.throws(() => form.payload());
  form.update({ enabled: false });
  assert.equal(form.value().access_token, "");
  assert.equal(form.payload().access_token, undefined);
  assert.equal(form.payload().clear_access_token, true);
  assert.equal(form.payload().admin_token, "replace");
  form.update({ clear_access_token: false, max_calls_per_turn: "2.2" });
  assert.throws(() => form.payload());
});

test("a rejected connection write retains the draft; an accepted write clears it before catalog retry", async () => {
  let writes = 0;
  let failRead = false;
  const page = settings({
    saveSearchConnection: async (body) => {
      if (++writes === 1) throw new Error(body.access_token);
      failRead = true;
      return { ...saved, base_url: "https://new.invalid" };
    },
    searchServices: async () => {
      if (failRead) throw new Error("unavailable");
      return [service];
    },
  });
  await page.reload();
  page.connection()!.update({ base_url: "https://new.invalid", access_token: "do-not-echo" });
  await page.saveConnection();
  assert.equal(page.connection()!.value().access_token, "do-not-echo");
  assert.ok(page.connectionError());
  assert.doesNotMatch(page.connectionError(), /do-not-echo/);
  await page.saveConnection();
  assert.equal(page.connection()!.dirty(), false);
  assert.equal(page.connection()!.value().access_token, "");
  assert.ok(page.connectionNotice());
  assert.equal(page.connectionError(), "");
  assert.deepEqual(page.services(), []);
  assert.ok(page.catalogError());
  failRead = false;
  await page.refresh();
  assert.equal(page.catalogError(), "");
  assert.deepEqual(page.services(), [service]);
  assert.equal(writes, 2);
});

test("changing GPT authorization removes both forms of API key intent and DeepSeek only accepts key mode", () => {
  const form = createServiceDraft(service);
  form.update({ api_key: "replacement" });
  form.update({ auth_mode: "shared_chatgpt" });
  assert.equal(form.value().api_key, "");
  assert.deepEqual(form.payload(), {
    name: "新闻", enabled: true, kind: "gpt", model: "gpt-5", auth_mode: "shared_chatgpt", clear_api_key: false,
  });
  form.update({ auth_mode: "api_key" });
  form.update({ clear_api_key: true });
  assert.equal(form.payload().clear_api_key, true);
  form.update({ auth_mode: "shared_chatgpt" });
  form.update({ auth_mode: "api_key" });
  form.update({ api_key: "   " });
  assert.equal(form.payload().clear_api_key, false);
  assert.equal(form.payload().api_key, undefined);

  const fresh = createServiceDraft(null);
  fresh.update({ kind: "gpt" });
  fresh.update({ name: "  新闻  ", model: "another" });
  fresh.update({ kind: "deepseek" });
  assert.deepEqual(fresh.payload(), {
    name: "新闻", enabled: true, kind: "deepseek", model: null, auth_mode: "api_key", clear_api_key: false,
  });
});

test("a successful service write closes the editor and survives a failed refresh without retrying the write", async () => {
  const updated = { ...service, name: "科技新闻" };
  let writes = 0;
  let reads = 0;
  const page = settings({
    saveSearchService: async () => { writes++; return updated; },
    searchServices: async () => {
      if (++reads === 2) throw new Error("offline");
      return [writes ? updated : service];
    },
  });
  await page.reload();
  page.edit(service);
  await page.saveService(createServiceDraft(updated).payload());
  assert.equal(page.editor(), undefined);
  assert.deepEqual(page.services(), [updated]);
  assert.ok(page.catalogNotice());
  assert.ok(page.catalogError());
  await page.refresh();
  assert.equal(page.catalogError(), "");
  assert.equal(writes, 1);
});

test("a paid search needs fresh consent and remains locked until its usage reload completes", async () => {
  const response = Promise.withResolvers<SearchResponse>();
  const usage = Promise.withResolvers<SearchUsageDashboard>();
  const refreshing = Promise.withResolvers<void>();
  const queries: string[] = [];
  const page = settings({
    testSearchService: async (_, text) => { queries.push(text); return response.promise; },
    searchUsage: async () => { refreshing.resolve(); return usage.promise; },
  });
  await page.reload();
  const form = page.createTest(service);
  form.setQuery("first");
  form.setConsent(true);
  form.setQuery("  公开问题  ");
  await form.submit();
  assert.deepEqual(queries, []);
  form.setConsent(true);
  const search = form.submit();
  assert.equal(form.consent(), false);
  await page.refresh();
  response.resolve(result);
  await refreshing.promise;
  assert.equal(form.result(), result);
  form.setConsent(true);
  await form.submit();
  usage.reject(new Error("usage unavailable"));
  await search;
  assert.deepEqual(queries, ["公开问题"]);
  assert.equal(form.error(), "");
  assert.equal(form.result(), result);
  assert.ok(page.usage.error());
  assert.equal(page.usage.dashboard(), undefined);
});

test("a failed real search consumes consent only once and refreshes usage; Unicode length is counted by code point", async () => {
  let attempts = 0;
  let reads = 0;
  const page = settings({
    testSearchService: async () => { attempts++; throw new Error("offline"); },
    searchUsage: async (from, to) => { reads++; return emptyRange(from, to); },
  });
  await page.reload();
  const form = page.createTest(service);
  form.setQuery("𠮷".repeat(129));
  form.setConsent(true);
  await form.submit();
  assert.ok(form.error());
  assert.equal(attempts, 0);
  form.setQuery("𠮷".repeat(128));
  form.setConsent(true);
  await form.submit();
  await form.submit();
  assert.ok(form.error());
  assert.equal(attempts, 1);
  assert.equal(reads, 1);
});

test("a disabled connection does not load an unavailable catalog or permit real searches", async () => {
  let reads = 0;
  let attempts = 0;
  const page = settings({
    searchConnection: async () => ({ ...saved, enabled: false }),
    searchServices: async () => { reads++; return [service]; },
    testSearchService: async () => { attempts++; return result; },
  });
  await page.reload();
  await page.refresh();
  const form = page.createTest(service);
  form.setQuery("公开问题");
  form.setConsent(true);
  await form.submit();
  assert.equal(reads, 0);
  assert.equal(attempts, 0);
  assert.equal(page.catalogError(), "");
});

test("a catalog replacement invalidates the old service's consent even when the service ID is reused", async () => {
  let current = service;
  let attempts = 0;
  const page = settings({
    searchServices: async () => [current],
    testSearchService: async () => { attempts++; return result; },
  });
  await page.reload();
  const form = page.createTest(service);
  form.setQuery("公开问题");
  form.setConsent(true);
  current = { ...service, auth_mode: "shared_chatgpt", has_api_key: false };
  await page.refresh();
  await form.submit();
  assert.equal(attempts, 0);
});

test("an explicit zero charge is distinct from a missing or invalid price", () => {
  const free = searchCost({ amount: 0, currency: "USD" });
  assert.match(free, /0 USD/);
  assert.notEqual(searchCost(null), free);
  assert.notEqual(searchCost({ amount: -1, currency: "USD" }), free);
});

test("changing range clears stale totals, ignores out-of-order success and keeps a failed range empty", async () => {
  const week = Promise.withResolvers<SearchUsageDashboard>();
  const spans: number[] = [];
  const page = settings({ searchUsage: async (from, to) => {
    const span = to - from;
    spans.push(span);
    if (span === 604_800_000) return week.promise;
    if (span === 2_592_000_000) throw new Error("unavailable");
    return emptyRange(from, to);
  } });
  const usage = page.usage;
  await usage.load(24);
  assert.ok(usage.dashboard());
  const old = usage.load(168);
  assert.equal(usage.dashboard(), undefined);
  await usage.load(720);
  week.resolve(emptyRange(0, 604_800_000));
  await old;
  assert.deepEqual(spans, [86_400_000, 604_800_000, 2_592_000_000]);
  assert.equal(usage.hours(), 720);
  assert.ok(usage.error());
  assert.equal(usage.dashboard(), undefined);
  assert.equal(usage.loading(), false);
});
