import { createSignal, onCleanup, onMount, Show } from "solid-js";
import type { SearchAuthMode, SearchService, SearchServiceKind, SearchServiceWrite } from "./api";
import { createServiceDraft } from "./searchDrafts";

export function SearchServiceEditor(props: {
  initial: SearchService | null;
  saving: boolean;
  onSave: (body: SearchServiceWrite) => Promise<void>;
  onCancel: () => void;
}) {
  const { initial } = props;
  const { value, update, dirty, payload, reset } = createServiceDraft(initial);
  const [error, setError] = createSignal("");
  let nameInput!: HTMLInputElement;
  onMount(() => nameInput.focus());
  onCleanup(reset);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (props.saving) return;
    setError("");
    let body: SearchServiceWrite;
    try { body = payload(); }
    catch (failure) {
      setError((failure as Error).message);
      return;
    }
    if (initial?.has_api_key && body.auth_mode === "shared_chatgpt"
      && !confirm("改用 ChatGPT 订阅将删除此引擎已保存的 API key，确认切换吗？")) return;
    try { await props.onSave(body); }
    catch { setError("未能确认保存，请检查引擎配置和连接。"); }
  }
  function cancel() {
    if (!dirty() || confirm("放弃未保存的引擎设置吗？")) props.onCancel();
  }

  return (
    <section class="admin-card" aria-labelledby="search-service-editor-title">
      <h3 id="search-service-editor-title">{initial ? "编辑搜索引擎" : "新增搜索引擎"}</h3>
      <form class="admin-editor" data-dirty={dirty()} aria-busy={props.saving} onSubmit={(event) => void submit(event)}>
        <fieldset disabled={props.saving}>
          <div class="admin-form-grid">
            <label>
              引擎名称
              <input name="search-service-name" ref={nameInput} required value={value().name}
                onInput={(event) => update({ name: event.currentTarget.value })} />
            </label>
            <label>
              提供商
              <select name="search-service-kind" disabled={!!initial} value={value().kind}
                onChange={(event) => update({ kind: event.currentTarget.value as SearchServiceKind })}>
                <option value="deepseek">DeepSeek Search / Fetch</option>
                <option value="gpt">GPT Web Search</option>
              </select>
            </label>
            <Show when={value().kind === "gpt"}>
              <label>
                授权方式
                <select name="search-service-auth" value={value().auth_mode}
                  onChange={(event) => update({ auth_mode: event.currentTarget.value as SearchAuthMode })}>
                  <option value="shared_chatgpt">ChatGPT 订阅 · 消耗账号额度</option>
                  <option value="api_key">API key · 按 API 计费</option>
                </select>
              </label>
            </Show>
            <label class="admin-check">
              <input name="search-service-enabled" type="checkbox" checked={value().enabled}
                onChange={(event) => update({ enabled: event.currentTarget.checked })} />
              启用此引擎
            </label>
          </div>
          <Show when={value().auth_mode === "api_key"} fallback={
            <p class="admin-note">
              复用本站 ChatGPT 账号，不另存订阅凭证，不回退到 API key。请在<a href="#accounts">账号连接</a>中管理授权。
              {initial?.has_api_key && "保存后将清除原有 API key。"}
            </p>
          }>
            <label>
              API key · {initial?.has_api_key ? "已配置" : "未配置"}
              <input name="search-service-key" type="password" autocomplete="new-password"
                value={value().api_key} disabled={value().clear_api_key}
                placeholder={value().clear_api_key ? "保存后清除" : initial?.has_api_key ? "留空保留" : "输入 API key"}
                onInput={(event) => update({ api_key: event.currentTarget.value })} />
            </label>
            <Show when={initial?.has_api_key}>
              <label class="admin-check">
                <input type="checkbox" checked={value().clear_api_key}
                  onChange={(event) => update({ clear_api_key: event.currentTarget.checked })} />
                保存时清除已有 API key
              </label>
            </Show>
            <p class="admin-note">按提供商的 API 价格计费。密钥不会回显，未配置密钥时无法搜索。</p>
          </Show>
          <Show when={value().kind === "gpt"}>
            <div class="admin-search-helper">
              <label>
                GPT 联网搜索模型（留空使用引擎默认模型）
                <input name="search-service-model" value={value().model}
                  onInput={(event) => update({ model: event.currentTarget.value })} />
              </label>
              <p class="admin-note">此模型负责联网查找来源，不是整理结果的辅助模型。辅助模型在「搜索组合」中从模型库选择。</p>
            </div>
          </Show>
        </fieldset>
        <Show when={error()}><p class="admin-error" role="alert">{error()}</p></Show>
        <div class="admin-actions">
          <button type="submit" class="primary" disabled={props.saving || !dirty()}>
            {props.saving ? "保存中…" : "保存引擎"}
          </button>
          <button type="button" disabled={props.saving} onClick={cancel}>取消</button>
        </div>
      </form>
    </section>
  );
}
