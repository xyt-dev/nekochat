import assert from "node:assert/strict";
import { test } from "bun:test";
import { createRoot } from "solid-js";
import { emptyModel, type AdminApi, type Provider, type UpstreamModel } from "../src/admin/api";
import {
  adoptMetadata, changeModelTarget, modelDraft, modelSpec, needsKeyConfirmation,
  providerDraft, providerRequest,
} from "../src/admin/catalogForms";
import { createModelDirectory } from "../src/admin/modelDirectory";

const site: Provider = {
  key: "relay", label: "中转", base_url: "https://relay.test/v1", has_api_key: true, protocol: "responses",
};
const row = (upstream_id: string): UpstreamModel => ({
  upstream_id, listed_model_id: null, supported: true, defaults: null,
});

test("a partial site import reports committed writes once and retries only unfinished models with stale lists", async () => {
  const writes: string[] = [];
  const committed: string[][] = [];
  let rejectSecond = true;
  const saveModel: AdminApi["saveModel"] = async (id, spec) => {
    assert.equal(id, null);
    assert.equal(spec.provider, "relay");
    assert.equal(spec.protocol, "responses");
    writes.push(spec.upstream_id);
    if (spec.upstream_id === "b" && rejectSecond) throw new Error("上架失败");
    return { ...spec, id: `listed-${spec.upstream_id}` };
  };
  const saveSite = async () => { writes.push("site"); return site; };
  const directory = createRoot(() => createModelDirectory({
    api: { saveModel }, listed: () => new Set(["local"]),
    // The shell handles a refresh error without replacing its last known list.
    onCommitted: async () => { committed.push([...writes]); },
  }));
  const rows = [row("a"), row("local"), { ...row("upstream"), listed_model_id: "known" },
    { ...row("unsupported"), supported: false }, row("b"), row("c")];
  await directory.load(async () => rows);
  directory.selectAll(rows);
  assert.deepEqual([...directory.selected()], ["a", "b", "c"]);
  const first = directory.submit(saveSite);
  await directory.submit(saveSite);
  assert.equal(await first, false);
  assert.deepEqual(committed, [["site", "a", "b"]]);
  assert.deepEqual([...directory.selected()], ["b", "c"]);
  assert.match(directory.error(), /b/);
  assert.equal(directory.listed(rows[0]), true);
  rejectSecond = false;
  await directory.load(async () => rows);
  directory.selectAll(rows);
  assert.equal(await directory.submit(saveSite), true);
  assert.deepEqual(writes, ["site", "a", "b", "b", "c"]);
  assert.equal(committed.length, 2);
  assert.equal(directory.selected().size, 0);
});

test("a lost first import response reconciles the listing before retrying the remaining models", async () => {
  const saved = new Set<string>();
  const writes: string[] = [];
  const directory = createRoot(() => createModelDirectory({
    api: { saveModel: async (_, spec) => {
      writes.push(spec.upstream_id);
      if (spec.upstream_id === "first") throw new Error("connection closed");
      return { ...spec, id: "listed" };
    } },
    listed: () => saved,
    onCommitted: async () => { saved.add("first"); },
  }));
  const rows = [row("first"), row("second")];
  await directory.load(async () => rows);
  directory.selectAll(rows);
  await directory.submit(site);
  assert.deepEqual([...directory.selected()], ["second"]);
  assert.equal(directory.listed(rows[0]), true);
  assert.equal(directory.error(), "");
  await directory.submit(site);
  assert.deepEqual(writes, ["first", "second"]);
});

test("a failed provider write keeps the selection and never starts model writes or refresh", async () => {
  const directory = createRoot(() => createModelDirectory({
    api: { saveModel: async () => assert.fail("saved before the site existed") },
    listed: () => new Set(), onCommitted: async () => assert.fail("no successful write"),
  }));
  await directory.load(async () => [row("first")]);
  directory.selectAll(directory.rows()!);
  assert.equal(await directory.submit(async () => { throw new Error("无效请求头"); }), false);
  assert.equal(directory.savedSite(), undefined);
  assert.deepEqual([...directory.selected()], ["first"]);
  assert.match(directory.error(), /无效请求头/);
});

test("switching sites discards late discovery responses and invalidates old selections", async () => {
  const directory = createRoot(() => createModelDirectory({
    api: { saveModel: async () => assert.fail() }, listed: () => new Set(), onCommitted: async () => assert.fail(),
  }));
  await directory.load(async () => [row("previous")]);
  directory.selectAll(directory.rows()!);
  const { promise, resolve } = Promise.withResolvers<UpstreamModel[]>();
  const pending = directory.load(() => promise);
  directory.reset();
  await directory.load(async () => [row("current")]);
  resolve([row("previous")]);
  await pending;
  assert.deepEqual(directory.rows(), [row("current")]);
  assert.equal(directory.selected().size, 0);
});

test("disposing during an import stops the next write but still reports the committed model", async () => {
  let leave!: () => void;
  const writes: string[] = [];
  const directory = createRoot((dispose) => {
    leave = dispose;
    return createModelDirectory({
      api: { saveModel: async (_, spec) => {
        writes.push(spec.upstream_id);
        leave();
        return { ...spec, id: "saved" };
      } },
      listed: () => new Set(), onCommitted: async () => { writes.push("refresh"); },
    });
  });
  await directory.load(async () => [row("first"), row("second")]);
  directory.selectAll(directory.rows()!);
  await directory.submit(site);
  assert.deepEqual(writes, ["first", "refresh"]);
});

test("preserving a key checks both effective origins without warning for paths or an explicit replacement", () => {
  const draft = providerDraft(site, []);
  const preserve = providerRequest({ ...draft, base_url: "https://relay.test:443/v2" }, "  ", true);
  assert.equal("api_key" in preserve, false);
  assert.equal(needsKeyConfirmation(site, preserve), false);
  assert.equal(needsKeyConfirmation(site, { ...preserve, base_url: "http://relay.test/v1" }), true);
  assert.equal(needsKeyConfirmation(site, { ...preserve, models_url: "https://relay.test:8443/models" }), true);
  const other = { ...site, models_url: "https://directory.test/catalog" };
  assert.equal(needsKeyConfirmation(other, preserve), true);
  const replace = providerRequest({ ...draft, base_url: "https://new.test/v1" }, " replacement ", true);
  assert.equal(replace.api_key, "replacement");
  assert.equal(needsKeyConfirmation(site, replace), false);
  assert.throws(() => providerRequest(draft, "   ", false));
  assert.throws(() => providerRequest({ ...draft, base_url: "https://relay.test/?token=value" }, "replacement", true));
});

test("a saved protocol takes priority over existing model inference; official endpoints react to changed IDs", () => {
  const old = { ...emptyModel("relay", "legacy"), id: "listed" };
  assert.equal(providerDraft(site, [old]).protocol, "responses");
  assert.equal(providerDraft({ ...site, protocol: null }, [{ ...old, protocol: "responses" }]).protocol, "responses");
  const official = { ...site, key: "official", base_url: "https://opencode.ai/zen/v1" };
  const draft = modelDraft(emptyModel("official", "glm-5", null, official));
  const gpt = changeModelTarget(draft, official, " gpt-6-luna ");
  assert.equal(gpt.protocol, "responses");
  assert.equal(changeModelTarget(gpt, official, "glm-5").protocol, "chat_completions");
  assert.equal(changeModelTarget(draft, site, "glm-5").protocol, "responses");
  assert.equal(changeModelTarget(gpt, { ...site, base_url: "https://api.deepseek.com/v1" }, "gpt-6").protocol, "chat_completions");
  const custom = changeModelTarget(draft, { ...site, base_url: "https://opencode.ai.proxy.test" }, "glm-5");
  assert.equal(changeModelTarget({ ...custom, protocol: "chat_completions" }, site, "new-id").protocol, "chat_completions");
});

test("official endpoint changes correct existing protocols before the editor locks them", () => {
  const old = emptyModel(site.key, "gpt-6", null, site);
  const deepseek = { ...site, base_url: "https://api.deepseek.com/v1" };
  const zen = { ...site, base_url: "https://opencode.ai/zen/v1" };
  assert.equal(modelSpec(modelDraft(old, deepseek)).protocol, "chat_completions");
  old.protocol = "chat_completions";
  old.reasoning = { style: "deepseek", levels: ["high"], default: "high" };
  const corrected = modelSpec(modelDraft(old, zen));
  assert.equal(corrected.protocol, "responses");
  assert.equal(corrected.reasoning.style, "effort");
  assert.equal(modelSpec(modelDraft(old, site)).protocol, "chat_completions");
});

test("changing a model identity cannot bill new calls using the old rates or capacity", () => {
  const old = emptyModel(site.key, "old", null, site);
  old.price = { cached_in: 0.1, uncached_in: 0.5, output: 1.25 };
  old.context_window = 64000;
  const draft = modelDraft(old);
  const incoming = { ...old, price: { cached_in: null, uncached_in: 0, output: null }, context_window: null };
  for (const changed of [
    changeModelTarget(draft, site, "new"),
    changeModelTarget(draft, { ...site, key: "second" }, "old"),
  ]) {
    const next = modelSpec(adoptMetadata(changed, incoming, false));
    assert.deepEqual(next.price, incoming.price);
    assert.equal(next.context_window, null);
  }
  assert.deepEqual(modelSpec(changeModelTarget(draft, site, " old ")).price, old.price);
});

test("metadata preserves undisclosed rates and capacity, including a known zero, without applying names in price-only mode", () => {
  const spec = emptyModel("relay", "custom", null, site);
  spec.context_window = 64000;
  spec.price = { cached_in: 0.3, uncached_in: null, output: 2 };
  const draft = modelDraft(spec);
  const metadata = { ...spec, display_name: "新名称", context_window: null,
    price: { cached_in: null, uncached_in: 0, output: null } };
  const prices = modelSpec(adoptMetadata(draft, metadata, true));
  assert.equal(prices.display_name, "custom");
  assert.deepEqual(prices.price, { cached_in: 0.3, uncached_in: 0, output: 2 });
  const all = modelSpec(adoptMetadata(draft, metadata, false));
  assert.equal(all.display_name, "新名称");
  assert.equal(all.context_window, 64000);
  assert.deepEqual(all.price, prices.price);
  assert.equal(modelSpec(draft).price.uncached_in, null);
  assert.equal(modelSpec({ ...draft, context_window: "1.5M" }).context_window, 1500000);
  assert.throws(() => modelSpec({ ...draft, context_window: "0" }));
  assert.throws(() => modelSpec({ ...draft, price: { ...draft.price, output: "-1" } }));
  const subscription = changeModelTarget(draft, { key: "chatgpt-subscription", label: "ChatGPT" }, "gpt-6");
  assert.equal(subscription.protocol, "chatgpt_responses");
  assert.deepEqual(modelSpec(subscription).price, { cached_in: null, uncached_in: null, output: null });
});
