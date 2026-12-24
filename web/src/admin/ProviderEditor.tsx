import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { errorMessage, type AdminApi, type ListedModel, type Provider, type ProviderProtocol, type ProviderWrite } from "./api";
import { needsKeyConfirmation, providerDraft, providerRequest, type ProviderDraft } from "./catalogForms";
import { DirectoryList } from "./DirectoryList";
import { createModelDirectory } from "./modelDirectory";

export function ProviderEditor(props: {
  api: AdminApi;
  initial: Provider | null;
  models: ListedModel[];
  onCommitted: (message: string) => Promise<void>;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const initial = providerDraft(props.initial, props.models);
  const hasKey = props.initial?.has_api_key === true;
  const [draft, setDraft] = createSignal(initial);
  const [credential, setCredential] = createSignal("");
  const [validation, setValidation] = createSignal("");
  const siteKey = createMemo(() => draft().key.trim());
  const listed = createMemo(() => {
    const ids = new Set<string>();
    for (const model of props.models) if (model.provider === siteKey()) ids.add(model.upstream_id);
    return ids;
  });
  const directory = createModelDirectory({ api: props.api, listed, onCommitted: props.onCommitted });
  const dirty = () => directory.selected().size > 0 || (!directory.savedSite() && (
    !!credential() || draft().key !== initial.key || draft().label !== initial.label
    || draft().base_url !== initial.base_url || draft().models_url !== initial.models_url
    || draft().session_header !== initial.session_header || draft().protocol !== initial.protocol
  ));
  let heading!: HTMLHeadingElement;
  onMount(() => heading.focus());
  onCleanup(() => setCredential(""));

  function update(fields: Partial<ProviderDraft>) {
    setDraft((current) => ({ ...current, ...fields }));
    setValidation("");
    if ("key" in fields || "base_url" in fields || "models_url" in fields || "session_header" in fields) {
      directory.reset();
    }
  }

  function updateKey(value: string) {
    setCredential(value);
    setValidation("");
    directory.reset();
  }

  function protocolStatus() {
    if (draft().protocol !== initial.protocol) return "未保存，仅影响新上架的模型";
    if (props.initial?.protocol) return "已保存，不改变现有模型";
    if (initial.inferred) return "根据现有模型推定，尚未保存";
    if (initial.mixed) return "现有模型协议不同，请选择默认协议";
    return "保存后用于新上架的模型";
  }

  function prepare(saving: boolean) {
    setValidation("");
    try {
      const body = providerRequest(draft(), credential(), hasKey);
      if (saving && !draft().label.trim()) throw new Error("请填写站点名称");
      if (needsKeyConfirmation(props.initial, body)
        && !confirm("API 或目录地址的来源已变更。允许向新地址发送已保存的 API Key 吗？")) return;
      return body;
    } catch (failure) {
      setValidation(errorMessage(failure));
    }
  }

  async function send<T>(body: ProviderWrite, request: (body: ProviderWrite) => Promise<T>) {
    try {
      return await request(body);
    } catch (failure) {
      if (body.api_key && errorMessage(failure).includes(body.api_key)) {
        throw new Error("请检查站点地址和 API Key 后重试");
      }
      throw failure;
    }
  }

  function discover() {
    if (directory.busy()) return;
    const body = prepare(false);
    if (body) void directory.load(() => send(body, props.api.discoverProvider));
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (directory.busy()) return;
    const saved = directory.savedSite();
    if (saved) {
      if (!directory.selected().size) return;
      if (await directory.submit(saved)) props.onSaved("站点与所选模型已保存");
      return;
    }
    const body = prepare(true);
    if (!body) return;
    const complete = await directory.submit(async () => {
      const site = await send(body, (request) => props.api.saveProvider(props.initial?.key ?? null, request));
      setCredential("");
      return site;
    });
    if (complete) props.onSaved(directory.notice());
  }

  function cancel() {
    if (directory.busy()) return;
    const saved = directory.savedSite();
    if (dirty() && !confirm(saved ? "放弃剩余勾选？已保存的站点和模型不会撤销。" : "放弃未保存的站点设置和勾选？")) return;
    if (saved) props.onSaved(directory.notice());
    else props.onCancel();
  }

  return (
    <section class="admin-card admin-editor" aria-labelledby="provider-editor-title"
      data-dirty={dirty()} aria-busy={directory.busy()}>
      <h2 id="provider-editor-title" ref={heading} tabIndex={-1}>
        {directory.savedSite() ? "继续上架模型" : props.initial ? "编辑 API 站点" : "新增 API 站点"}
      </h2>
      <form noValidate onSubmit={(event) => void save(event)}>
        <Show when={!directory.savedSite()}>
          <fieldset disabled={directory.busy()}>
            <div class="admin-form-grid">
              <label>站点名称
                <input name="provider-label" required value={draft().label}
                  onInput={(event) => update({ label: event.currentTarget.value })} />
              </label>
              <label>站点标识
                <input name="provider-key" required disabled={!!props.initial} value={draft().key}
                  onInput={(event) => update({ key: event.currentTarget.value })} />
                <small>用于关联模型，保存后不可更改。</small>
              </label>
              <label>API 地址
                <input name="provider-base-url" type="url" required value={draft().base_url}
                  onInput={(event) => update({ base_url: event.currentTarget.value })} />
              </label>
              <div>
                <label>API Key
                  <input name="provider-api-key" type="password" autocomplete="new-password" required={!hasKey}
                    value={credential()} onInput={(event) => updateKey(event.currentTarget.value)} />
                  <small data-testid="provider-key-status">
                    {credential().trim() ? (hasKey ? "待替换，保存后生效" : "待保存")
                      : hasKey ? "已配置，留空保留现有 Key" : "未配置"}
                  </small>
                </label>
                <Show when={hasKey && credential()}>
                  <button type="button" onClick={() => updateKey("")}>保留现有 Key</button>
                </Show>
              </div>
              <label>新模型默认协议
                <select name="provider-protocol" value={draft().protocol}
                  onChange={(event) => update({ protocol: event.currentTarget.value as ProviderProtocol })}>
                  <option value="chat_completions">Chat Completions</option>
                  <option value="responses">Responses</option>
                </select>
                <small data-testid="provider-protocol-status">{protocolStatus()}。官方站点以模型要求为准。</small>
              </label>
            </div>
            <details>
              <summary>自定义目录与请求头</summary>
              <div class="admin-form-grid">
                <label>模型列表地址
                  <input name="provider-models-url" type="url" value={draft().models_url}
                    onInput={(event) => update({ models_url: event.currentTarget.value })} />
                  <small>留空使用 API 地址下的 /models。</small>
                </label>
                <label>会话标识请求头名称
                  <input name="provider-session-header" value={draft().session_header}
                    onInput={(event) => update({ session_header: event.currentTarget.value })} />
                </label>
              </div>
            </details>
          </fieldset>
          <div class="admin-section-heading">
            <div>
              <h3>从目录上架</h3>
              <p class="admin-note">使用当前地址与 Key 获取目录，不保存设置。也可只保存站点。</p>
            </div>
            <button type="button" disabled={directory.busy()} onClick={discover}>
              {directory.loading() ? "获取中…" : directory.rows() ? "刷新模型列表" : "获取模型列表"}
            </button>
          </div>
        </Show>
        <Show when={directory.rows()}>
          <DirectoryList selection={directory} disabled={directory.busy()} />
        </Show>
        <Show when={directory.notice()}><p class="admin-notice" role="status">{directory.notice()}</p></Show>
        <Show when={validation() || directory.error()}>
          <p class="admin-error" role="alert">{validation() || directory.error()}</p>
        </Show>
        <div class="admin-actions">
          <Show when={!directory.savedSite() || directory.selected().size || directory.saving()}>
            <button type="submit" class="primary" disabled={directory.busy()}>
              {directory.saving() ? (directory.progress() ? `已上架 ${directory.progress()} 个…` : "保存中…")
                : directory.savedSite() ? `重试上架所选（${directory.selected().size}）`
                : directory.selected().size ? `保存站点并上架所选（${directory.selected().size}）` : "保存站点"}
            </button>
          </Show>
          <button type="button" disabled={directory.busy()} onClick={cancel}>
            {directory.savedSite() ? "完成" : "取消"}
          </button>
        </div>
      </form>
    </section>
  );
}
