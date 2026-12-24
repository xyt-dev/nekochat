import { For, onMount, Show } from "solid-js";
import type { AdminApi, SearchService } from "./api";
import { SearchConnectionForm } from "./SearchConnectionForm";
import { SearchServiceEditor } from "./SearchServiceEditor";
import { SearchServiceTest } from "./SearchServiceTest";
import { SearchUsagePanel } from "./SearchUsagePanel";
import { createSearchSettings } from "./searchSettings";

function ServiceSummary(props: { service: SearchService }) {
  const { service } = props;
  return (
    <div>
      <h3>{service.name} <span class="admin-badge">{service.kind === "deepseek" ? "DeepSeek" : "GPT"}</span></h3>
      <p class="admin-note">
        {service.enabled ? "已启用" : "已停用"} · {service.supports_fetch ? "搜索与网页获取" : "搜索"}
        {service.model && ` · ${service.model}`}
      </p>
      <p class="admin-note">
        <Show when={service.auth_mode === "shared_chatgpt"} fallback={
          <>API key {service.has_api_key ? "已配置" : "未配置"} · 按 API 计费</>
        }>
          ChatGPT 订阅 · {service.connected ? "账号已连接" : "账号未连接"} · <a href="#accounts">账号连接</a>
        </Show>
      </p>
    </div>
  );
}

export function SearchServices(props: { api: AdminApi }) {
  const page = createSearchSettings(props.api);
  onMount(() => void page.reload());
  function remove(service: SearchService) {
    if (confirm(`删除搜索服务「${service.name}」？仍被角色绑定的服务不能删除。`)) void page.remove(service);
  }
  return (
    <div class="admin-search" data-saving={page.activity() === "delete"}>
      <SearchConnectionForm state={page} />
      <Show when={page.connection()?.saved.enabled}>
        <section class="admin-search-services" aria-labelledby="search-directory-title">
          <div class="admin-section-heading">
            <div>
              <h2 id="search-directory-title">服务目录</h2>
              <p class="admin-note">按角色绑定服务。GPT 可复用本站 ChatGPT 账号，修改账号连接后请刷新目录。</p>
            </div>
            <div class="admin-actions">
              <button type="button" disabled={page.locked()} onClick={() => void page.refresh()}>
                {page.activity() === "refresh" ? "读取中…" : "刷新目录"}
              </button>
              <button type="button" class="primary" disabled={page.catalogDisabled()} onClick={() => page.edit(null)}>
                新增搜索服务
              </button>
            </div>
          </div>
          <Show when={page.catalogNotice()}><p class="admin-notice" role="status">{page.catalogNotice()}</p></Show>
          <Show when={page.catalogError()}><p class="admin-error" role="alert">{page.catalogError()}</p></Show>
          <Show when={page.deleteError()}><p class="admin-error" role="alert">{page.deleteError()}</p></Show>
          <Show when={page.editor()} keyed>{(editor) => (
            <SearchServiceEditor initial={editor.initial} saving={page.activity() === "saveService"}
              onSave={page.saveService} onCancel={page.cancel} />
          )}</Show>
          <For each={page.services()} fallback={
            <Show when={!page.catalogDisabled()}><p class="admin-empty">尚未配置搜索服务。</p></Show>
          }>{(service) => {
            const test = page.createTest(service);
            return (
              <article class="admin-card">
                <div class="admin-section-heading">
                  <ServiceSummary service={service} />
                  <div class="admin-actions">
                    <button type="button" disabled={page.catalogDisabled()} onClick={() => page.edit(service)}>编辑</button>
                    <button type="button" class="danger" disabled={page.catalogDisabled()} onClick={() => remove(service)}>删除</button>
                  </div>
                </div>
                <SearchServiceTest service={service} test={test} />
              </article>
            );
          }}</For>
        </section>
      </Show>
      <SearchUsagePanel services={page.services()} usage={page.usage} />
    </div>
  );
}
