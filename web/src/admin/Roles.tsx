import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { Character, SearchGroup, Settings } from "./api";
import type { CatalogProps } from "./catalog";
import { ProfileAvatar } from "./AvatarInput";
import { CharacterEditor } from "./CharacterEditor";
import { bindingIssue } from "./characterDraft";
import { groupLabel } from "./searchGroups";

export function Roles(props: CatalogProps) {
  const [editing, setEditing] = createSignal<{ initial: Character | null } | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [query, setQuery] = createSignal("");
  const blocked = () => busy() || !!editing();
  let disposed = false;
  const controller = new AbortController();
  onCleanup(() => { disposed = true; controller.abort(); });

  // Search is optional. An unavailable engine must not block the rest of role management.
  const [groups, setGroups] = createSignal<SearchGroup[]>([]);
  const [searchStatus, setSearchStatus] = createSignal<"loading" | "ready" | "failed">("loading");
  const groupNames = createMemo(() => new Map(groups().map((group) => [group.id, groupLabel(group, props.models)])));
  async function loadGroups() {
    setSearchStatus("loading");
    try {
      const items = await props.api.searchGroups(controller.signal);
      if (disposed) return;
      setGroups(items);
      setSearchStatus("ready");
    } catch {
      if (!disposed) setSearchStatus("failed");
    }
  }
  onMount(() => void loadGroups());

  // Keep the server's chat picker order, including its tie-breaks for equal sort values.
  const roles = createMemo(() => {
    const models = new Map(props.models.map((model) => [model.id, model]));
    return props.characters.map((role) => {
      const model = models.get(role.model_id ?? "");
      const issue = role.enabled ? bindingIssue(role.model_id, model, props.providers) : "已停用";
      return { role, model, issue };
    });
  });
  const visible = createMemo(() => {
    const text = query().trim().toLocaleLowerCase();
    if (!text) return roles();
    return roles().filter(({ role, model }) =>
      [role.name, role.display_name, model?.display_name].some((value) => value?.toLocaleLowerCase().includes(text)));
  });

  function edit(initial: Character | null) {
    setError("");
    setNotice("");
    setEditing({ initial });
  }

  async function committed(message: string, settings?: Settings) {
    if (!disposed) {
      setBusy(true);
      if (editing()) {
        setEditing(null);
        setQuery("");
      }
      setNotice(message);
    }
    // The shell owns catalog invalidation and the read-only retry, even after navigation.
    await props.onCommitted(message, settings);
    if (!disposed) setBusy(false);
  }

  async function mutate(action: () => Promise<Settings | void>, message: string) {
    if (blocked() || disposed) return;
    setBusy(true);
    setError("");
    setNotice("");
    let settings: Settings | void;
    try {
      settings = await action();
    } catch {
      if (!disposed) {
        setError("无法确认更改，请刷新后检查角色状态。");
        setBusy(false);
      }
      return;
    }
    await committed(message, settings ?? undefined);
  }

  function changeDefault(id: string | null) {
    void mutate(() => props.api.saveSettings({ ...props.settings, default_character_id: id }), "默认角色已更新");
  }

  function remove(role: Character) {
    if (!confirm(`永久删除角色「${role.display_name}」？历史回复保留原显示名，删除后无法恢复。`)) return;
    void mutate(() => props.api.deleteCharacter(role.id), "角色已删除");
  }

  return (
    <section aria-labelledby="roles-title" aria-busy={busy()} data-saving={busy()}>
      <div class="admin-section-heading">
        <div>
          <h2 id="roles-title">聊天角色</h2>
          <p class="admin-note">用户只看到角色。模型、生成参数和系统提示词仅管理员可见。</p>
        </div>
        <button type="button" class="primary" disabled={blocked()} onClick={() => edit(null)}>新增角色</button>
      </div>
      <Show when={error()}><p class="admin-error" role="alert">{error()}</p></Show>
      <Show when={notice()}><p class="admin-notice" role="status">{notice()}</p></Show>

      <Show when={editing()} keyed>{(draft) => (
        <CharacterEditor
          api={props.api} initial={draft.initial} models={props.models} providers={props.providers} packs={props.packs}
          search={{ groups: groups(), status: searchStatus(), reload: loadGroups }}
          onCancel={() => setEditing(null)} onSaved={() => committed("角色已保存，下一轮生效")}
        />
      )}</Show>

      <Show when={roles().length} fallback={<p class="admin-empty">暂无角色。新增角色并绑定模型后，用户即可在聊天中选择。</p>}>
        <div class="admin-form-grid">
          <label>
            默认角色
            <select
              name="default-character" disabled={blocked()} value={props.settings.default_character_id ?? ""}
              onChange={(event) => {
                const id = event.currentTarget.value || null;
                event.currentTarget.value = props.settings.default_character_id ?? "";
                changeDefault(id);
              }}
            >
              <option value="">第一个可用角色</option>
              <For each={roles()}>{({ role, issue }) => (
                <option value={role.id} disabled={!!issue} selected={props.settings.default_character_id === role.id}>
                  {role.display_name} · {role.name}{issue ? `（${issue}）` : ""}
                </option>
              )}</For>
            </select>
          </label>
          <label>
            搜索角色或模型
            <input type="search" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
          </label>
        </div>
        <p class="admin-note">优先保留用户上次的选择。默认角色不可用时，按排序从小到大选取第一个可用角色。</p>
        <div class="admin-card-list">
          <For each={visible()} fallback={<p class="admin-empty">没有匹配的角色</p>}>{({ role, model, issue }) => (
            <article class="admin-card" data-character-id={role.id}>
              <div class="admin-section-heading">
                <div class="admin-identity">
                  <ProfileAvatar value={role.avatar} label={role.display_name} />
                  <div>
                    <h3>
                      {role.display_name}{" "}
                      <Show when={props.settings.default_character_id === role.id}><small class="admin-badge">默认</small></Show>
                    </h3>
                    <p class="admin-note">{role.name} · 排序 {role.sort}</p>
                  </div>
                </div>
                <span class="admin-badge">{issue || "聊天可用"}</span>
              </div>
              <p class="admin-note">
                模型：{model?.display_name ?? (role.model_id ? "已下架" : "未绑定")}
                {" · "}搜索组合：{role.search_service_id ? groupNames().get(role.search_service_id)
                  ?? (searchStatus() === "loading" ? "读取中…" : `保留原绑定 · ${role.search_service_id}`) : "未绑定"}
              </p>
              <p class="admin-note">
                资源包：{role.resource_packs.map((id) => props.packs.find((pack) => pack.id === id)?.name ?? id).join("、") || "无"}
                {" · "}背景：{role.background ? `${Math.round(role.background.opacity * 100)}%` : "无"}
              </p>
              <Show when={role.system_prompt}>
                <details>
                  <summary>系统提示词</summary>
                  <pre class="admin-prompt">{role.system_prompt}</pre>
                </details>
              </Show>
              <div class="admin-actions">
                <button type="button" disabled={blocked()} onClick={() => edit(role)}>编辑</button>
                <button
                  type="button" disabled={blocked() || !!issue || props.settings.default_character_id === role.id}
                  onClick={() => changeDefault(role.id)}
                >设为默认</button>
                <button type="button" class="danger" disabled={blocked()} onClick={() => remove(role)}>删除</button>
              </div>
            </article>
          )}</For>
        </div>
      </Show>
    </section>
  );
}
