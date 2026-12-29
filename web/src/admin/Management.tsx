import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { emptyModel, errorMessage, type ListedModel, type ModelSpec, type Provider, type UpstreamModel } from "./api";
import type { CatalogProps } from "./catalog";
import { protocolNames, subscriptionKey } from "./catalogForms";
import { DirectoryList } from "./DirectoryList";
import { createModelDirectory } from "./modelDirectory";
import { ModelEditor } from "./ModelEditor";
import { ProviderEditor } from "./ProviderEditor";

function createCatalogList<T extends Provider | ListedModel>(onCommitted: CatalogProps["onCommitted"]) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [removed, setRemoved] = createSignal(new Set<T>());
  let disposed = false;
  onCleanup(() => { disposed = true; });

  function feedback(message = "") {
    setError("");
    setNotice(message);
  }

  async function committed(message: string) {
    if (!disposed) { setBusy(true); feedback(message); }
    try { await onCommitted(message); }
    finally { if (!disposed) setBusy(false); }
  }

  async function remove(item: T, question: string, request: () => Promise<void>, message: string) {
    if (disposed || busy() || removed().has(item) || !confirm(question)) return;
    setBusy(true);
    feedback();
    try {
      await request();
    } catch (failure) {
      if (!disposed) { setError(errorMessage(failure)); setBusy(false); }
      return;
    }
    // Don't offer the same deletion again if the shell has to keep the previous list.
    if (!disposed) setRemoved((current) => new Set(current).add(item));
    await committed(message);
  }

  return { busy, error, notice, feedback, removed, remove, committed };
}

function Feedback(props: { error: string; notice: string }) {
  return (
    <>
      <Show when={props.error}><p class="admin-error" role="alert">{props.error}</p></Show>
      <Show when={props.notice}><p class="admin-notice" role="status">{props.notice}</p></Show>
    </>
  );
}

export function Providers(props: CatalogProps) {
  const list = createCatalogList<Provider>(props.onCommitted);
  const [editing, setEditing] = createSignal<{ initial: Provider | null }>();
  const [query, setQuery] = createSignal("");
  const sites = createMemo(() => props.providers.filter((site) => site.key !== subscriptionKey && !list.removed().has(site)));
  const visible = createMemo(() => {
    const term = query().trim().toLocaleLowerCase();
    return term ? sites().filter((site) => `${site.label} ${site.key} ${site.base_url}`.toLocaleLowerCase().includes(term)) : sites();
  });
  const counts = createMemo(() => {
    const result = new Map<string, number>();
    for (const model of props.models) result.set(model.provider, (result.get(model.provider) ?? 0) + 1);
    return result;
  });

  return (
    <Show when={editing()} keyed fallback={
      <section aria-labelledby="providers-title" aria-busy={list.busy()} data-saving={list.busy()}>
        <div class="admin-section-heading">
          <div>
            <h2 id="providers-title">已配置的站点（{sites().length}）</h2>
            <p class="admin-note">管理兼容 API 的地址、密钥和新模型默认协议。</p>
          </div>
          <button type="button" class="primary" disabled={list.busy()} onClick={() => setEditing({ initial: null })}>
            新增 API 站点
          </button>
        </div>
        <Feedback error={list.error()} notice={list.notice()} />
        <Show when={sites().length} fallback={<p class="admin-empty">还没有 API 站点。新增站点时可同时选择要上架的模型。</p>}>
          <div class="admin-toolbar">
            <label>搜索站点名称、标识或地址
              <input name="provider-search" type="search" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
            </label>
          </div>
          <div class="admin-card-list">
            <For each={visible()} fallback={<p class="admin-empty">没有匹配的站点。</p>}>
              {(site) => (
                <article class="admin-card">
                  <div class="admin-section-heading">
                    <div>
                      <h3>{site.label}</h3>
                      <p class="admin-note"><span class="mono">{site.key}</span> · {site.managed ? "管理端配置" : "服务器配置"}</p>
                      <p class="admin-note">{site.base_url}</p>
                    </div>
                    <div class="admin-actions">
                      <button type="button" disabled={list.busy()} onClick={() => setEditing({ initial: site })}>编辑站点</button>
                      <button type="button" class="danger" disabled={list.busy()} onClick={() => void list.remove(
                        site, `删除站点「${site.label}」？关联的模型与角色将暂不可用，历史记录保留。`,
                        () => props.api.deleteProvider(site.key), "站点已删除，历史记录保留",
                      )}>删除站点</button>
                    </div>
                  </div>
                  <p class="admin-note">
                    {site.has_api_key ? "Key 已配置" : "未配置 Key"} · {site.protocol ? `默认 ${protocolNames[site.protocol]}` : "未设置默认协议"}
                    {" · "}{counts().get(site.key) ?? 0} 个模型
                  </p>
                </article>
              )}
            </For>
          </div>
        </Show>
      </section>
    }>
      {(editor) => (
        <ProviderEditor api={props.api} initial={editor.initial} models={props.models} onCommitted={props.onCommitted}
          onCancel={() => { list.feedback(); setEditing(undefined); }}
          onSaved={(message) => { list.feedback(message); setEditing(undefined); setQuery(""); }} />
      )}
    </Show>
  );
}

function ListedModels(props: {
  rows: ListedModel[];
  sites: Map<string, Provider>;
  busy: boolean;
  provider: string;
  selectProvider: (key: string) => void;
  edit: (model: ListedModel) => void;
  remove: (model: ListedModel) => void;
}) {
  const [query, setQuery] = createSignal("");
  const [protocol, setProtocol] = createSignal("");
  const sources = createMemo(() => [...new Set(props.rows.map((model) => model.provider))]);
  const visible = createMemo(() => {
    const term = query().trim().toLocaleLowerCase();
    return props.rows.filter((model) => {
      if (props.provider && model.provider !== props.provider) return false;
      if (protocol() && model.protocol !== protocol()) return false;
      return !term || `${model.display_name} ${model.upstream_id} ${model.id}`.toLocaleLowerCase().includes(term);
    });
  });
  return (
    <Show when={props.rows.length} fallback={<p class="admin-empty">暂无上架模型。</p>}>
      <div class="admin-toolbar">
        <label class="admin-grow">搜索名称或模型 ID
          <input name="model-search" type="search" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
        <label>提供商
          <select name="model-filter-provider" value={props.provider} onChange={(event) => props.selectProvider(event.currentTarget.value)}>
            <option value="">全部提供商</option>
            <For each={sources()}>{(key) => <option value={key}>{props.sites.get(key)?.label ?? key}</option>}</For>
          </select>
        </label>
        <label>协议
          <select name="model-filter-protocol" value={protocol()} onChange={(event) => setProtocol(event.currentTarget.value)}>
            <option value="">全部协议</option>
            <For each={Object.entries(protocolNames)}>{([key, name]) => <option value={key}>{name}</option>}</For>
          </select>
        </label>
      </div>
      <div class="admin-card-list">
        <For each={visible()} fallback={<p class="admin-empty">没有符合条件的模型。</p>}>
          {(model) => {
            const site = createMemo(() => props.sites.get(model.provider));
            return (
              <article class="admin-card">
                <div class="admin-section-heading">
                  <div>
                    <h3>{model.display_name}</h3>
                    <p class="admin-note">
                      {site()?.label ?? model.provider} · <span class="mono">{model.upstream_id}</span> · 排序 {model.sort}
                    </p>
                    <Show when={!site() || site()?.connected === false}>
                      <small class="admin-badge">{site() ? "账号未连接" : "站点已删除"}</small>
                    </Show>
                  </div>
                  <div class="admin-actions">
                    <button type="button" disabled={props.busy} onClick={() => props.edit(model)}>编辑</button>
                    <button type="button" class="danger" disabled={props.busy} onClick={() => props.remove(model)}>下架</button>
                  </div>
                </div>
                <p class="admin-note">
                  {protocolNames[model.protocol]} · {model.vision ? "支持图片" : "无图片输入"} · 上下文 {model.context_window?.toLocaleString() ?? "未知"}
                </p>
                <p class="admin-note">思考：{model.reasoning.style === "none" ? "无" : model.reasoning.levels.join(" / ")}</p>
              </article>
            );
          }}
        </For>
      </div>
    </Show>
  );
}

export function Models(props: CatalogProps) {
  const list = createCatalogList<ListedModel>(props.onCommitted);
  const [editor, setEditor] = createSignal<{ modelId: string | null; initial: ModelSpec }>();
  const [filter, setFilter] = createSignal("");
  const [directoryKey, setDirectoryKey] = createSignal("");
  const sites = createMemo(() => new Map(props.providers.map((item) => [item.key, item])));
  const available = createMemo(() => props.providers.filter((item) => item.connected !== false));
  const preferred = createMemo(() => available().find((item) => item.key === filter()) ?? available()[0]);
  const rows = createMemo(() => props.models.filter((item) => !list.removed().has(item)));
  const listed = createMemo(() => {
    const ids = new Set<string>();
    for (const model of rows()) if (model.provider === directoryKey()) ids.add(model.upstream_id);
    return ids;
  });
  const directory = createModelDirectory({ api: props.api, listed, onCommitted: props.onCommitted });
  const busy = () => list.busy() || directory.saving();
  let disposed = false;
  onCleanup(() => { disposed = true; });
  createEffect(() => {
    if (filter() && !rows().some((item) => item.provider === filter())) setFilter("");
    if (directoryKey() && !available().some((item) => item.key === directoryKey())) {
      directory.reset();
      setDirectoryKey("");
    }
  });

  function browse(key: string) {
    if (busy()) return;
    if (key !== directoryKey()) {
      if (directory.selected().size && !confirm("放弃当前目录中未上架的勾选项？")) return;
      list.feedback();
      directory.reset();
      setDirectoryKey(key);
    }
    if (key) void directory.load(() => props.api.directory(key));
  }

  function add(item?: UpstreamModel) {
    const site = directoryKey() ? sites().get(directoryKey()) : preferred();
    if (!site || busy()) return;
    setEditor({ modelId: null, initial: emptyModel(site.key, item?.upstream_id, item?.defaults, site) });
  }

  async function saved(model: ListedModel) {
    if (!disposed) {
      if (directoryKey() === model.provider) directory.markListed(model.upstream_id);
      setEditor(undefined);
    }
    await list.committed("模型已保存");
  }

  return (
    <>
      <Show when={editor()} keyed>{(draft) => (
        <ModelEditor api={props.api} providers={props.providers} initial={draft.initial} modelId={draft.modelId}
          onSaved={saved} onCancel={() => setEditor(undefined)} />
      )}</Show>
      <div hidden={!!editor()}>
        <Feedback error={list.error()} notice={list.notice()} />
        <section hidden={!!directoryKey()} aria-labelledby="models-title" aria-busy={list.busy()} data-saving={list.busy()}>
          <div class="admin-section-heading">
            <div>
              <h2 id="models-title">已上架模型（{rows().length}）</h2>
              <p class="admin-note">上架后可绑定聊天角色，也可在<a href="#search">搜索服务</a>中选作整理结果的辅助模型。</p>
            </div>
            <div class="admin-actions">
              <button type="button" disabled={!preferred() || busy()} onClick={() => add()}>手动上架</button>
              <button type="button" class="primary" disabled={!preferred() || busy()} onClick={() => browse(preferred()!.key)}>从目录上架</button>
            </div>
          </div>
          <Show when={!available().length}>
            <p class="admin-note">请先新增 API 站点或连接 ChatGPT 账号。</p>
          </Show>
          <ListedModels rows={rows()} sites={sites()} busy={busy()} provider={filter()} selectProvider={setFilter}
            edit={(model) => setEditor({ modelId: model.id, initial: model })}
            remove={(model) => void list.remove(model,
              `下架「${model.display_name}」？绑定它的角色将无法聊天，历史统计保留。搜索组合仍在使用的辅助模型不能下架。`,
              () => props.api.deleteModel(model.id), "模型已下架",
            )} />
        </section>
        <Show when={directoryKey()}>
          <section class="admin-card admin-editor" aria-labelledby="directory-title"
            data-dirty={directory.selected().size > 0} aria-busy={busy()}>
            <div class="admin-section-heading">
              <div>
                <h2 id="directory-title">从目录上架</h2>
                <p class="admin-note">使用站点默认协议，官方站点以模型要求为准。未公布的价格保持未知。</p>
              </div>
              <button type="button" disabled={busy()} onClick={() => browse("")}>返回已上架模型</button>
            </div>
            <div class="admin-toolbar">
              <label>提供商
                <select name="directory-provider" disabled={busy()} value={directoryKey()} onChange={(event) => {
                  browse(event.currentTarget.value);
                  event.currentTarget.value = directoryKey();
                }}>
                  <For each={available()}>{(site) => (
                    <option value={site.key} selected={site.key === directoryKey()}>{site.label} · {site.key}</option>
                  )}</For>
                </select>
              </label>
              <button type="button" disabled={busy() || directory.loading()} onClick={() => browse(directoryKey())}>
                {directory.loading() ? "获取中…" : directory.rows() ? "刷新模型目录" : "获取模型目录"}
              </button>
              <button type="button" disabled={busy()} onClick={() => add()}>手动上架</button>
            </div>
            <Show when={directory.rows()}>
              <DirectoryList selection={directory} disabled={busy() || directory.loading()} configure={add} />
            </Show>
            <Feedback error={directory.error()} notice={directory.notice()} />
            <Show when={directory.rows()?.length}>
              <div class="admin-actions">
                <button type="button" class="primary" disabled={busy() || directory.loading() || !directory.selected().size}
                  onClick={() => void directory.submit(sites().get(directoryKey())!)}>
                  {directory.saving() ? `已上架 ${directory.progress()} 个…` : `上架所选（${directory.selected().size}）`}
                </button>
              </div>
            </Show>
          </section>
        </Show>
      </div>
    </>
  );
}
