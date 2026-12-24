import assert from "node:assert/strict";
import { test } from "bun:test";
import { createCatalog } from "../src/admin/catalog";
import type { Provider } from "../src/admin/api";

const site = { key: "test", label: "Test" };
const reads = () => ({
  providers: async () => [site],
  models: async () => [],
  characters: async () => [],
  settings: async () => ({ default_character_id: null as string | null }),
  resourcePacks: async () => [],
});

test("unavailable packs or roles do not make API sites or the model library unavailable", async () => {
  const api = {
    ...reads(),
    resourcePacks: async () => { throw new Error("资源读取失败"); },
    characters: async () => { throw new Error("角色读取失败"); },
  };
  for (const page of ["providers", "models"] as const) {
    const list = createCatalog(api, page);
    await list.reload();
    assert.deepEqual(list.data()?.providers, [site]);
    assert.equal(list.error(), "");
  }
});

test("a committed default survives a failed refresh, and the retry only reads", async () => {
  const api = reads();
  const list = createCatalog(api, "roles");
  await list.reload();
  api.settings = async () => { throw new Error("offline"); };
  await list.onCommitted("默认角色已更新", { default_character_id: "second" });
  assert.equal(list.data()?.settings.default_character_id, "second");
  assert.match(list.error(), /默认角色已更新.*offline/);
  api.settings = async () => ({ default_character_id: "second" });
  await list.reload();
  assert.equal(list.error(), "");
  assert.equal(list.data()?.settings.default_character_id, "second");
});

test("a slow older catalog response cannot undo a completed provider update", async () => {
  const old = Promise.withResolvers<Provider[]>();
  const api = { ...reads(), providers: () => old.promise };
  const list = createCatalog(api, "providers");
  const first = list.reload();
  api.providers = async () => [{ ...site, label: "Updated" }];
  await list.onCommitted("已保存");
  old.resolve([site]);
  await first;
  assert.equal(list.data()?.providers[0].label, "Updated");
  assert.equal(list.loading(), false);
});
