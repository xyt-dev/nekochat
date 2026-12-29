import { Show } from "solid-js";
import type { ConnectionDraft } from "./searchDrafts";
import type { SearchConnectionState } from "./searchSettings";

function TokenInput(props: {
  name: string;
  title: string;
  configured: boolean;
  enabled: boolean;
  token: string;
  clear: boolean;
  onInput: (value: string) => void;
  onClear: (value: boolean) => void;
}) {
  return (
    <div>
      <label>
        {props.title} · {props.configured ? "已配置" : "未配置"}
        <input name={props.name} type="password" autocomplete="new-password"
          disabled={props.clear} value={props.token}
          placeholder={props.clear ? "保存后清除" : props.configured ? "留空保留" : "输入令牌"}
          onInput={(event) => props.onInput(event.currentTarget.value)} />
      </label>
      <Show when={props.configured}>
        <label class="admin-check">
          <input type="checkbox" disabled={props.enabled} checked={props.clear}
            onChange={(event) => props.onClear(event.currentTarget.checked)} />
          保存时清除{props.title}
        </label>
      </Show>
    </div>
  );
}

export function SearchConnectionForm(props: { state: SearchConnectionState }) {
  const state = props.state;
  function reload() {
    if (state.connection()?.dirty() && !confirm("重新读取将丢弃未保存的连接设置和令牌，继续吗？")) return;
    void state.reload();
  }
  function save(event: SubmitEvent, form: ConnectionDraft) {
    event.preventDefault();
    const draft = form.value();
    const reusingToken = (form.saved.has_access_token && !draft.clear_access_token && !draft.access_token.trim())
      || (form.saved.has_admin_token && !draft.clear_admin_token && !draft.admin_token.trim());
    if (reusingToken && draft.base_url.trim().replace(/\/+$/, "") !== form.saved.base_url
      && !confirm("引擎地址已更改。启用后，保留的令牌将发送到新地址。确认信任该地址吗？")) return;
    void state.saveConnection();
  }
  return (
    <section class="admin-card" aria-labelledby="search-connection-title">
      <div class="admin-section-heading">
        <div>
          <h2 id="search-connection-title">连接设置</h2>
          <p class="admin-note">连接独立搜索服务后，可添加引擎、创建组合并绑定角色。停用不会删除原配置。</p>
        </div>
        <button type="button" disabled={state.locked()} onClick={reload}>
          {state.activity() === "reload" ? "读取中…" : "重新读取"}
        </button>
      </div>
      <Show when={state.connection()} keyed>{(form) => (
        <form class="admin-editor" data-dirty={form.dirty()} aria-busy={state.activity() === "saveConnection"}
          onSubmit={(event) => save(event, form)}>
          <fieldset disabled={state.locked()}>
            <div class="admin-form-grid">
              <label>
                引擎地址
                <input name="search-base-url" type="url" required={form.value().enabled} autocomplete="off"
                  value={form.value().base_url} onInput={(event) => form.update({ base_url: event.currentTarget.value })} />
              </label>
              <label class="admin-check">
                <input name="search-enabled" type="checkbox" checked={form.value().enabled}
                  disabled={form.value().clear_access_token || form.value().clear_admin_token}
                  onChange={(event) => form.update({ enabled: event.currentTarget.checked })} />
                启用角色搜索
              </label>
            </div>
            <div class="admin-search-secrets">
              <TokenInput name="search-access-token" title="运行令牌" configured={form.saved.has_access_token}
                enabled={form.value().enabled} token={form.value().access_token} clear={form.value().clear_access_token}
                onInput={(access_token) => form.update({ access_token })}
                onClear={(clear_access_token) => form.update({ clear_access_token })} />
              <TokenInput name="search-admin-token" title="管理令牌" configured={form.saved.has_admin_token}
                enabled={form.value().enabled} token={form.value().admin_token} clear={form.value().clear_admin_token}
                onInput={(admin_token) => form.update({ admin_token })}
                onClear={(clear_admin_token) => form.update({ clear_admin_token })} />
            </div>
            <p class="admin-note">两种令牌须不同。留空保留，不会回显；清除前请先关闭角色搜索。</p>
            <details>
              <summary>全局超时与单引擎默认上限</summary>
              <p class="admin-note">连接超时是所有请求的上限。以下次数和条数仅适用于自动生成的单引擎组合；自定义组合单独设置。</p>
              <div class="admin-form-grid">
                <label>
                  请求超时（秒，1–180）
                  <input name="search-timeout" type="number" min="1" max="180" required value={form.value().timeout_secs}
                    onInput={(event) => form.update({ timeout_secs: event.currentTarget.value })} />
                </label>
                <label>
                  每轮搜索和读取共用（1–8 次）
                  <input name="search-max-calls" type="number" min="1" max="8" required value={form.value().max_calls_per_turn}
                    onInput={(event) => form.update({ max_calls_per_turn: event.currentTarget.value })} />
                </label>
                <label>
                  每次搜索最多返回（1–10 条）
                  <input name="search-max-results" type="number" min="1" max="10" required value={form.value().max_results}
                    onInput={(event) => form.update({ max_results: event.currentTarget.value })} />
                </label>
              </div>
            </details>
          </fieldset>
          <div class="admin-actions">
            <button class="primary" type="submit" disabled={state.locked() || !form.dirty()}>
              {state.activity() === "saveConnection" ? "保存中…" : "保存连接"}
            </button>
            <button type="button" disabled={state.locked() || !form.saved.enabled} onClick={() => void state.checkConnection()}>
              {state.activity() === "check" ? "验证中…" : "测试已保存连接（不计费）"}
            </button>
          </div>
        </form>
      )}</Show>
      <Show when={state.connectionError()}><p class="admin-error" role="alert">{state.connectionError()}</p></Show>
      <Show when={state.connectionNotice()}><p class="admin-notice" role="status">{state.connectionNotice()}</p></Show>
    </section>
  );
}
