import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import { createRoot } from "solid-js";
import { emptyModel, type AdminApi, type SearchConnection, type SearchGroup, type SearchResponse,
  type SearchGroupResponse, type SearchService, type SearchUsageDashboard } from "../src/admin/api";
import { createGroupDraft, groupLabel } from "../src/admin/searchGroups";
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
const deepseek: SearchService = { ...service, id: "b", name: "资料", kind: "deepseek", model: null };
const provider = { key: "site", label: "站点", connected: true };
const model = {
  ...emptyModel("site", "reader"), id: "m", display_name: "阅读助手",
  reasoning: { style: "effort" as const, levels: ["low", "high"], default: "low" },
};
const group: SearchGroup = {
  id: "g", name: "混合检索", enabled: true, connected: true, implicit: false, bound_roles: 1,
  mode: "fallback", engines: [{ service_id: "a", limit: 10 }, { service_id: "b", limit: 50 }],
  max_results: 25, search_budget: 2, fetch_budget: 0, timeout_secs: 45, degrade: true,
  helper: { model_id: "m", effort: "high", threshold_tokens: 0, max_tokens: 512, prompt: "按来源分段", fallback: false },
};
const single: SearchGroup = {
  ...group, id: "a", name: "新闻", implicit: true, helper: null,
  engines: [{ service_id: "a", limit: 7 }], timeout_secs: 160,
};
const directory = { services: [service, deepseek], models: [model], providers: [provider] };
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
      searchGroups: async () => [single],
      models: async () => [model],
      providers: async () => [provider],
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

test("reordering keeps limits attached to their engine and never writes group identity or secrets", () => {
  const draft = createGroupDraft(group, false, directory);
  draft.move(1, -1);
  draft.update({ name: "  资料优先 " });
  assert.deepEqual(draft.payload(), {
    name: "资料优先", enabled: true, mode: "fallback", degrade: true,
    engines: [{ service_id: "b", limit: 50 }, { service_id: "a", limit: 10 }],
    max_results: 25, search_budget: 2, fetch_budget: 0, timeout_secs: 45,
    helper: { model_id: "m", effort: "high", threshold_tokens: 0, max_tokens: 512, prompt: "按来源分段", fallback: false },
  });
  assert.equal(group.engines[0].service_id, "a");
  draft.limit(1, "11");
  assert.throws(() => draft.payload(), /10/);
  draft.limit(1, "10");
  draft.update({ search_budget: "1" });
  assert.throws(() => draft.payload(), /搜索/);
  draft.update({ search_budget: "2", fetch_budget: "" });
  assert.throws(() => draft.payload(), /网页/);
});

test("new groups need an explicit choice and cannot repeat a provider or enable a helper implicitly", () => {
  const draft = createGroupDraft(null, false, directory);
  draft.update({ name: "新组合" });
  assert.throws(() => draft.payload(), /引擎/);
  draft.add("b");
  draft.add("b");
  draft.limit(0, "50");
  assert.deepEqual(draft.payload().engines, [{ service_id: "b", limit: 50 }]);
  assert.equal(draft.payload().helper, null);
  draft.update({ useHelper: true });
  assert.throws(() => draft.payload(), /模型/);
  draft.update({ model_id: "m", effort: "invalid" });
  assert.throws(() => draft.payload(), /档位/);
  draft.update({ effort: "", threshold_tokens: "0", max_tokens: "8192", prompt: "𠮷".repeat(4000) });
  assert.equal(draft.payload().helper?.effort, null);
  draft.update({ prompt: "𠮷".repeat(4001) });
  assert.throws(() => draft.payload(), /4000/);
  draft.update({ useHelper: false });
  assert.equal(draft.payload().helper, null);
});

test("a legacy group is read-only; its copy uses a new ID, no helper and valid explicit timeout", async () => {
  const writes: (string | null)[] = [];
  let committed: SearchGroup | undefined;
  const page = settings({
    searchGroups: async () => {
      if (committed) throw new Error("private payload");
      return [single];
    },
    saveSearchGroup: async (id, body) => {
      writes.push(id);
      return committed = { ...body, id: "copy", connected: true, implicit: false, bound_roles: 0 };
    },
  });
  await page.reload();
  page.editGroup(single);
  assert.equal(page.groupEditor(), undefined);
  page.editGroup(single, true);
  const edit = page.groupEditor()!;
  const body = createGroupDraft(edit.initial, edit.copy, directory).payload();
  assert.equal(body.timeout_secs, 120);
  assert.equal(body.helper, null);
  await page.saveGroup(body);
  assert.equal(page.groupEditor(), undefined);
  assert.deepEqual(page.groups(), [single, committed]);
  assert.ok(page.groupError());
  assert.doesNotMatch(page.groupError(), /private payload/);
  await page.refresh();
  assert.deepEqual(writes, [null]);
  assert.equal(page.catalogDisabled(), false);
});

test("group tests consume fresh consent for that configuration and ignore results after navigation", async () => {
  let current = group;
  const sent: string[] = [];
  const response = Promise.withResolvers<SearchGroupResponse>();
  const page = settings({
    searchGroups: async () => [current],
    testSearchGroup: async (id, query) => { sent.push(`${id}:${query}`); return response.promise; },
    searchUsage: async (from, to) => emptyRange(from, to),
  });
  await page.reload();
  const old = page.createTest(current);
  old.setQuery("旧问题");
  old.setConsent(true);
  current = { ...group, helper: null };
  await page.refresh();
  await old.submit();
  const fresh = page.createTest(current);
  fresh.setQuery("  新问题  ");
  fresh.setConsent(true);
  const running = fresh.submit();
  await fresh.submit();
  assert.deepEqual(sent, ["g:新问题"]);
  assert.equal(fresh.consent(), false);
  dispose!();
  response.resolve({ sources: [], summary: "late", elapsed_ms: 1, attempts: [], helper_status: "off" });
  await running;
  assert.equal(fresh.result(), undefined);
});

test("role options distinguish a single engine from an equally named multi-engine group with helper", () => {
  const sameName = { ...group, name: single.name };
  assert.notEqual(groupLabel(single, [model]), groupLabel(sameName, [model]));
  assert.match(groupLabel(sameName, [model]), /阅读助手/);
  assert.match(groupLabel({ ...sameName, connected: false }, [model]), /不可用/);
});

test("a bound or automatic group cannot be deleted and an outdated list cannot remove a replacement", async () => {
  const removed: string[] = [];
  const free = { ...group, id: "free", bound_roles: 0 };
  const automatic = { ...single, bound_roles: 0 };
  let current = free;
  const page = settings({
    searchGroups: async () => [group, automatic, current],
    deleteSearchGroup: async (id) => { removed.push(id); },
  });
  await page.reload();
  await page.removeGroup(group);
  await page.removeGroup(automatic);
  current = { ...free, name: "替换" };
  await page.refresh();
  await page.removeGroup(free);
  assert.deepEqual(removed, []);
  await page.removeGroup(current);
  assert.deepEqual(removed, ["free"]);
});

test("an unreadable helper catalog cannot authorize paid helper tests or block engine repairs", async () => {
  let attempts = 0;
  const page = settings({
    searchGroups: async () => [group],
    models: async () => { throw new Error("sensitive upstream response"); },
    testSearchGroup: async () => { attempts++; throw new Error("unexpected"); },
  });
  await page.reload();
  const test = page.createTest(group);
  test.setQuery("公开问题");
  test.setConsent(true);
  await test.submit();
  assert.equal(attempts, 0);
  assert.ok(page.modelError());
  assert.doesNotMatch(page.modelError(), /sensitive/);
  page.edit(service);
  assert.equal(page.editor()?.initial, service);
});
