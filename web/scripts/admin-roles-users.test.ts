import assert from "node:assert/strict";
import { test } from "bun:test";
import { createRoot } from "solid-js";
import type { Character, ListedModel, UserAdmin, UserSettings } from "../src/admin/api";
import {
  bindingIssue, characterDraft, characterRecipe, clearConflicts, parameterConflicts,
} from "../src/admin/characterDraft";
import { createUserDirectory, userChanges, validateAccount } from "../src/admin/userDirectory";

const provider = { key: "site", label: "站点" };
const model: ListedModel = {
  id: "m", display_name: "对话", upstream_id: "upstream", provider: provider.key, sort: 0,
  protocol: "chat_completions", reasoning: { style: "effort", levels: ["high"], default: null },
  vision: false, context_window: null, price: { cached_in: null, uncached_in: null, output: null },
};
const pack = { id: "guide", name: "指引", description: "", skill: "", attribution: "", sticker_count: 0, assets: [] };
const role: Character = {
  id: "r", created_at: 1, updated_at: 2, name: "角色", display_name: "小猫", enabled: false, sort: -4,
  model_id: "m", search_service_id: "offline", avatar: "/api/avatars/face",
  system_prompt: "  保留换行\n", resource_packs: ["guide"], sticker_identity: "self", sticker_frequency: "rare",
  background: { url: "/api/resources/guide/image.png", opacity: 0, position: "right" },
  parameters: {
    effort: "high", temperature: 0, top_p: 0.75, max_output_tokens: 32, seed: 0,
    frequency_penalty: -0.5, presence_penalty: 0, stop: ["\n\n", " END "],
  },
};
const catalog = { models: [model], providers: [provider], packs: [pack] };

test("renaming a disabled role keeps zero overrides, multiline stops, offline search and artwork", () => {
  const draft = { ...characterDraft(role), name: "  新名称 ", displayName: "  新昵称 " };
  const result = characterRecipe(draft, catalog);
  assert.deepEqual(result, {
    name: "新名称", display_name: "新昵称", enabled: false, sort: -4, model_id: "m",
    search_service_id: "offline", avatar: "/api/avatars/face", system_prompt: "  保留换行\n",
    resource_packs: ["guide"], sticker_identity: "self", sticker_frequency: "rare",
    background: { url: "/api/resources/guide/image.png", opacity: 0, position: "right" },
    parameters: {
      effort: "high", temperature: 0, top_p: 0.75, max_output_tokens: 32, seed: 0,
      frequency_penalty: -0.5, presence_penalty: 0, stop: ["\n\n", " END "],
    },
  });
});

test("a protocol change blocks saving until explicit cleanup, and clears only unsupported overrides", () => {
  const responses = { ...model, protocol: "responses" as const };
  const draft = characterDraft(role);
  const next = { ...catalog, models: [responses] };
  const conflicts = parameterConflicts(draft, responses);
  assert.deepEqual(conflicts.map((c) => c.key).sort(), ["frequency_penalty", "presence_penalty", "seed", "stop"]);
  assert.throws(() => characterRecipe(draft, next), /冲突/);
  assert.deepEqual(characterRecipe(draft, catalog).parameters, role.parameters);
  assert.deepEqual(characterRecipe({ ...draft, ...clearConflicts(conflicts) }, next).parameters,
    { effort: "high", temperature: 0, top_p: 0.75, max_output_tokens: 32 });
});

test("subscription models reject numeric zeros and stale reasoning levels even when advanced settings are closed", () => {
  const subscription = {
    ...model, protocol: "chatgpt_responses" as const,
    reasoning: { style: "effort" as const, levels: ["low"], default: "low" },
  };
  const draft = characterDraft(role);
  const next = { ...catalog, models: [subscription] };
  const conflicts = parameterConflicts(draft, subscription);
  assert.throws(() => characterRecipe(draft, next), /冲突/);
  const cleared = { ...draft, ...clearConflicts(conflicts) };
  assert.deepEqual(characterRecipe(cleared, next).parameters, {});
  assert.deepEqual(characterRecipe({ ...cleared, effort: "low" }, next).parameters, { effort: "low" });
});

test("unbinding keeps supported parameters and requires explicit removal of model-specific effort", () => {
  const unbound = { ...characterDraft(role), modelId: "" };
  assert.throws(() => characterRecipe(unbound, catalog), /冲突/);
  const recipe = characterRecipe({ ...unbound, effort: "", searchServiceId: "" }, catalog);
  assert.equal(recipe.model_id, null);
  assert.equal(recipe.search_service_id, null);
  assert.equal(recipe.parameters.seed, 0);
  assert.deepEqual(recipe.parameters.stop, ["\n\n", " END "]);
});

test("missing model, disconnected site and unavailable resources cannot be saved as a working binding", () => {
  const draft = characterDraft(role);
  assert.ok(bindingIssue("m", undefined, [provider]));
  assert.ok(bindingIssue("m", model, [{ ...provider, connected: false }]));
  assert.equal(bindingIssue("m", model, [provider]), "");
  assert.throws(() => characterRecipe(draft, { ...catalog, models: [] }), /模型/);
  assert.throws(() => characterRecipe(draft, { ...catalog, providers: [] }), /站点/);
  assert.throws(() => characterRecipe(draft, { ...catalog, packs: [] }), /资源包/);
});

test("rejects invalid integer bounds, excessive stop sequences and mismatched image types before writing", () => {
  const draft = characterDraft(role);
  for (const patch of [
    { sort: "" }, { sort: "1.2" }, { seed: "9007199254740992" }, { max_output_tokens: "4294967296" },
    { top_p: "1.01" }, { stop: ["1", "2", "3", "4", "5"] }, { avatar: "/api/backgrounds/a.png" },
    { background: "/api/avatars/face" }, { background: "https://example.org/image.png" },
  ]) assert.throws(() => characterRecipe({ ...draft, ...patch }, catalog));
});

const user: UserAdmin = {
  id: "u", username: "小猫", disabled: false, password_storage: "plain", avatar: "/api/avatars/a",
  last_character_id: null, last_conversation_id: null, created_at: 123,
};
const settings: UserSettings = { password_storage: "hash", legacy_conversations: 3 };

test("profile edits omit blank passwords and unchanged fields; resetting does not change login or storage", () => {
  assert.deepEqual(userChanges(user, "新名字", "", user.avatar), { username: "新名字" });
  assert.deepEqual(userChanges(user, user.username, "", null), { avatar: null });
  assert.deepEqual(userChanges(user, user.username, "  密码  ", user.avatar), { password: "  密码  " });
  assert.equal(validateAccount(user.username, "", false), "");
  assert.ok(validateAccount(user.username, "", true));
  assert.ok(validateAccount(user.username, "中文1", true));
  assert.equal(validateAccount(user.username, "中文12", true), "");
  assert.ok(validateAccount(user.username, "中".repeat(342), true));
});

test("a committed legacy assignment survives a failed refresh, blocks stale actions and retries only the read", async () => {
  const directory = createRoot(() => createUserDirectory({
    users: async () => ({ users: [user] }),
    userSettings: async () => {
      if (offline) throw new Error("private response");
      return { ...settings, legacy_conversations: count };
    },
    userPassword: async () => ({ password_storage: "plain", password: "not requested" }),
  }));
  let offline = false;
  let count = 3;
  let writes = 0;
  const assign = async () => { writes++; count = 0; return "已分配 3 个旧对话"; };
  await directory.reload();
  assert.equal(directory.snapshot()?.settings.legacy_conversations, 3);
  offline = true;
  await directory.mutate(assign);
  assert.equal(directory.notice(), "已分配 3 个旧对话");
  assert.match(directory.error(), /刷新/);
  assert.doesNotMatch(directory.error(), /private response/);
  assert.equal(directory.snapshot(), null);
  await directory.mutate(assign);
  await directory.reload();
  offline = false;
  await directory.reload();
  assert.equal(directory.snapshot()?.settings.legacy_conversations, 0);
  assert.equal(directory.error(), "");
  assert.equal(writes, 1);
});

test("pending and failed writes cannot be duplicated, reported as committed or echo a response", async () => {
  const directory = createRoot(() => createUserDirectory({
    users: async () => ({ users: [user] }), userSettings: async () => settings,
    userPassword: async () => ({ password_storage: "plain", password: "not requested" }),
  }));
  await directory.reload();
  const gate = Promise.withResolvers<string>();
  let writes = 0;
  const submit = () => { writes++; return gate.promise; };
  const pending = directory.mutate(submit);
  await directory.mutate(submit);
  gate.reject(new Error("sensitive payload"));
  await pending;
  assert.equal(writes, 1);
  assert.equal(directory.notice(), "");
  assert.ok(directory.error());
  assert.doesNotMatch(directory.error(), /sensitive payload/);
  assert.equal(directory.snapshot()?.users[0].username, "小猫");
});

test("a password arriving after refresh stays hidden and hashed credentials are never revealed", async () => {
  const delayed = Promise.withResolvers<{ password_storage: "plain"; password: string }>();
  let reads = 0;
  const hashed = { ...user, id: "h", password_storage: "hash" as const };
  const directory = createRoot(() => createUserDirectory({
    users: async () => ({ users: [user, hashed] }), userSettings: async () => settings,
    userPassword: async () => { reads++; return delayed.promise; },
  }));
  await directory.reload();
  await directory.reveal(hashed);
  assert.equal(reads, 0);
  const revealing = directory.reveal(user);
  await directory.reload();
  delayed.resolve({ password_storage: "plain", password: "test value" });
  await revealing;
  assert.equal(directory.password(), null);
  await directory.reveal(user);
  assert.equal(directory.password()?.value, "test value");
  directory.hidePassword();
  assert.equal(directory.password(), null);
});
