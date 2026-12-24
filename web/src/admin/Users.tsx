import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { AdminApi, PasswordStorage, UserAdmin, UserSettings } from "./api";
import { AvatarInput, ProfileAvatar } from "./AvatarInput";
import { createUserDirectory, userChanges, validateAccount, type UserDirectory } from "./userDirectory";

function UserEditor(props: {
  api: AdminApi;
  directory: UserDirectory;
  initial: UserAdmin | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const initial = props.initial;
  const [username, setUsername] = createSignal(initial?.username ?? "");
  const [password, setPassword] = createSignal("");
  const [avatar, setAvatar] = createSignal(initial?.avatar ?? null);
  const [uploading, setUploading] = createSignal(false);
  const [validation, setValidation] = createSignal("");
  const busy = () => props.directory.busy() || uploading();
  const dirty = () => !!password() || username() !== (initial?.username ?? "") || avatar() !== (initial?.avatar ?? null);
  let usernameField!: HTMLInputElement;
  onMount(() => usernameField.focus());
  onCleanup(() => setPassword(""));

  function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy()) return;
    const name = username().trim();
    const submitted = password();
    const error = validateAccount(name, submitted, !initial);
    setValidation(error);
    if (error) return;
    if (initial && submitted && !confirm(`重置「${initial.username}」的密码？现有登录会话将失效，存储方式不变。`)) return;
    void props.directory.mutate(async () => {
      if (!initial) {
        await props.api.createUser({ username: name, password: submitted });
        return "用户已创建";
      }
      await props.api.updateUser(initial.id, userChanges(initial, name, submitted, avatar()));
      return submitted ? "密码已重置，原有登录会话已失效" : "用户已更新";
    }, props.onSaved);
  }

  return (
    <section class="admin-card admin-editor" aria-labelledby="user-editor-title" data-dirty={dirty()} aria-busy={busy()}>
      <h3 id="user-editor-title">{initial ? `编辑用户 · ${initial.username}` : "创建用户"}</h3>
      <form onSubmit={save}>
        <fieldset disabled={busy()}>
          <div class="admin-form-grid">
            <label>
              用户名
              <input
                ref={usernameField} name="user-username" autocomplete="off" required value={username()}
                onInput={(event) => setUsername(event.currentTarget.value)}
              />
            </label>
            <label>
              {initial ? "重置密码（留空不修改）" : "初始密码"}
              <input
                name="user-password" type="password" autocomplete="new-password" required={!initial} value={password()}
                onInput={(event) => setPassword(event.currentTarget.value)}
              />
            </label>
          </div>
          <p class="admin-note">密码长度为 8–1024 个 UTF-8 字节，汉字通常占 3 个字节。</p>
          <Show when={initial} fallback={<p class="admin-note">创建后可上传头像。新用户没有管理权限，也不会自动获得旧对话。</p>}>
            <p class="admin-note">重置密码将退出此用户的所有登录会话，不改变密码存储方式。</p>
            <AvatarInput
              api={props.api} name="user-avatar" value={avatar()} disabled={busy()}
              onChange={setAvatar} onUploading={setUploading}
            />
          </Show>
        </fieldset>
        <Show when={validation() || props.directory.error()}>{(message) => (
          <p class="admin-error" role="alert">{message()}</p>
        )}</Show>
        <div class="admin-actions">
          <button type="submit" class="primary" disabled={busy() || (!!initial && !dirty())}>
            {props.directory.busy() ? "保存中…" : initial ? "保存用户" : "创建用户"}
          </button>
          <button type="button" disabled={busy()} onClick={props.onCancel}>取消</button>
        </div>
      </form>
    </section>
  );
}

function PasswordView(props: { directory: UserDirectory; user: UserAdmin; disabled: boolean }) {
  const result = createMemo(() => {
    const current = props.directory.password();
    return current?.userId === props.user.id ? current : null;
  });
  return (
    <div class="admin-password-view">
      <Show when={result()} fallback={
        <button type="button" disabled={props.disabled} onClick={() => void props.directory.reveal(props.user)}>查看密码</button>
      }>{(entry) => (
        <>
          <Show when={entry().value !== undefined} fallback={
            <p class="admin-note" role="status">{entry().error ?? "正在读取密码…"}</p>
          }>
            <p class="admin-password" aria-label="用户密码">{entry().value}</p>
          </Show>
          <button type="button" onClick={props.directory.hidePassword}>
            {entry().value !== undefined ? "隐藏密码" : "关闭"}
          </button>
        </>
      )}</Show>
    </div>
  );
}

function AccountPolicy(props: {
  settings: UserSettings;
  disabled: boolean;
  onChange: (mode: PasswordStorage) => void;
}) {
  return (
    <details class="admin-card admin-policy" open={props.settings.legacy_conversations > 0}>
      <summary>
        <strong>新账号密码存储</strong>
        <span class="admin-badge" data-password-storage={props.settings.password_storage}>
          {props.settings.password_storage === "plain" ? "明文" : "哈希"}
        </span>
      </summary>
      <p class="admin-note">仅影响之后注册或创建的账号。已有账号登录、重置密码时均保留原存储方式。</p>
      <div class="admin-actions" role="group" aria-label="新账号密码存储策略">
        <For each={["plain", "hash"] as const}>{(mode) => (
          <button
            type="button" aria-pressed={props.settings.password_storage === mode}
            disabled={props.disabled || props.settings.password_storage === mode} onClick={() => props.onChange(mode)}
          >{mode === "plain" ? "使用明文" : "使用哈希"}</button>
        )}</For>
      </div>
      <p class="admin-note">管理员可按需查看明文密码。哈希密码无法恢复原文。</p>
      <Show when={props.settings.legacy_conversations > 0}>
        <h4 class="admin-legacy-heading">未归属旧对话：<span data-legacy-conversations>{props.settings.legacy_conversations}</span></h4>
        <p class="admin-note">在目标用户下分配全部旧对话和附件。分配后仅该用户可访问，无法撤销。</p>
      </Show>
    </details>
  );
}

export function Users(props: { api: AdminApi }) {
  const directory = createUserDirectory(props.api);
  const [editing, setEditing] = createSignal<{ initial: UserAdmin | null } | null>(null);
  const [query, setQuery] = createSignal("");
  const blocked = () => directory.busy() || !!editing();
  const visible = createMemo(() => {
    const users = directory.snapshot()?.users ?? [];
    const text = query().trim().toLocaleLowerCase();
    return text ? users.filter((user) => user.username.toLocaleLowerCase().includes(text)) : users;
  });

  onMount(() => {
    void directory.reload();
    function hideWhenAway() {
      if (document.hidden) directory.hidePassword();
    }
    document.addEventListener("visibilitychange", hideWhenAway);
    onCleanup(() => document.removeEventListener("visibilitychange", hideWhenAway));
  });

  function edit(initial: UserAdmin | null) {
    directory.clearFeedback();
    setEditing({ initial });
  }

  function changeStorage(mode: PasswordStorage) {
    void directory.mutate(async () => {
      await props.api.saveUserSettings(mode);
      return `新账号将使用${mode === "hash" ? "哈希" : "明文"}存储密码，已有账号不变`;
    });
  }

  function toggleLogin(user: UserAdmin) {
    const message = user.disabled
      ? `重新启用「${user.username}」？此用户将可以登录。`
      : `停用「${user.username}」？现有登录会话将失效，用户无法再登录，历史数据保留。`;
    if (!confirm(message)) return;
    void directory.mutate(async () => {
      await props.api.updateUser(user.id, { disabled: !user.disabled });
      return user.disabled ? "已允许用户重新登录" : "用户已停用，现有登录会话已失效";
    });
  }

  function remove(user: UserAdmin) {
    if (!confirm(`永久删除「${user.username}」及其全部对话和附件？现有登录会话将失效，此操作不可撤销。`)) return;
    void directory.mutate(async () => {
      await props.api.deleteUser(user.id);
      return "用户及其数据已删除";
    });
  }

  function assignLegacy(user: UserAdmin, count: number) {
    if (!confirm(`把全部未归属旧对话（当前 ${count} 个）及附件分配给「${user.username}」？仅该用户可访问，此操作不可撤销。`)) return;
    void directory.mutate(async () => {
      const result = await props.api.assignLegacyConversations(user.id);
      return `已分配 ${result.assigned} 个旧对话`;
    });
  }

  return (
    <section aria-labelledby="users-title" aria-busy={directory.busy()} data-saving={directory.phase() === "saving"}>
      <div class="admin-section-heading">
        <div>
          <h2 id="users-title">聊天账号</h2>
          <p class="admin-note">每个账号独立登录，对话与附件互不可见。管理密码与聊天账号无关。</p>
        </div>
        <div class="admin-actions">
          <button type="button" disabled={blocked()} onClick={() => void directory.reload()}>
            {directory.phase() === "loading" ? "读取中…" : !directory.snapshot() && directory.error() ? "重试读取" : "刷新用户"}
          </button>
          <button type="button" class="primary" disabled={!directory.snapshot() || blocked()} onClick={() => edit(null)}>创建用户</button>
        </div>
      </div>
      <Show when={directory.notice()}><p class="admin-notice" role="status">{directory.notice()}</p></Show>
      <Show when={!editing() && directory.error()}><p class="admin-error" role="alert">{directory.error()}</p></Show>
      <Show when={!editing() && directory.phase() === "saving"}><p role="status">正在保存更改…</p></Show>
      <Show when={editing()} keyed>{(draft) => (
        <UserEditor
          api={props.api} directory={directory} initial={draft.initial}
          onCancel={() => { directory.clearFeedback(); setEditing(null); }}
          onSaved={() => { setEditing(null); setQuery(""); }}
        />
      )}</Show>
      <Show when={directory.snapshot()}>{(snapshot) => (
        <>
          <AccountPolicy settings={snapshot().settings} disabled={blocked()} onChange={changeStorage} />
          <Show when={snapshot().users.length} fallback={<p class="admin-empty">暂无用户。也可从聊天登录页注册。</p>}>
            <label>
              搜索用户名
              <input
                type="search" value={query()}
                onInput={(event) => { directory.hidePassword(); setQuery(event.currentTarget.value); }}
              />
            </label>
            <div class="admin-card-list">
              <For each={visible()} fallback={<p class="admin-empty">没有匹配的用户</p>}>{(user) => {
                const created = new Date(user.created_at);
                return (
                  <article class="admin-card" data-user-id={user.id}>
                    <div class="admin-section-heading">
                      <div class="admin-identity">
                        <ProfileAvatar label={user.username} value={user.avatar} />
                        <div>
                          <h3>{user.username} <span class="admin-badge">{user.disabled ? "已停用" : "已启用"}</span></h3>
                          <p class="admin-note">
                            {user.password_storage === "plain" ? "明文密码" : "哈希密码 · 不可查看原文"}
                            {" · "}<time dateTime={created.toISOString()}>{created.toLocaleString()}</time> 创建
                          </p>
                        </div>
                      </div>
                    </div>
                    <details><summary>账号标识</summary><p class="admin-note mono">{user.id}</p></details>
                    <div class="admin-actions">
                      <button type="button" disabled={blocked()} onClick={() => edit(user)}>编辑用户 / 重置密码</button>
                      <button type="button" disabled={blocked()} onClick={() => toggleLogin(user)}>
                        {user.disabled ? "启用用户" : "停用用户"}
                      </button>
                      <button type="button" class="danger" disabled={blocked()} onClick={() => remove(user)}>删除用户</button>
                    </div>
                    <Show when={user.password_storage === "plain"}>
                      <PasswordView directory={directory} user={user} disabled={blocked()} />
                    </Show>
                    <Show when={snapshot().settings.legacy_conversations > 0}>
                      <button
                        type="button" disabled={blocked()}
                        onClick={() => assignLegacy(user, snapshot().settings.legacy_conversations)}
                      >分配未归属旧对话（{snapshot().settings.legacy_conversations}）</button>
                    </Show>
                  </article>
                );
              }}</For>
            </div>
          </Show>
        </>
      )}</Show>
    </section>
  );
}
