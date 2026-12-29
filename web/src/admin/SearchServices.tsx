import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import type { AdminApi, SearchGroup, SearchService } from "./api";
import { SearchConnectionForm } from "./SearchConnectionForm";
import { SearchGroupEditor } from "./SearchGroupEditor";
import { SearchServiceEditor } from "./SearchServiceEditor";
import { SearchServiceTest } from "./SearchServiceTest";
import { SearchUsagePanel } from "./SearchUsagePanel";
import { engineLabel, modeNames, type GroupDirectory } from "./searchGroups";
import { createSearchSettings } from "./searchSettings";

const sections = ["搜索组合", "搜索引擎", "搜索用量", "连接设置"] as const;
type Section = typeof sections[number];

function GroupSummary(props: GroupDirectory & { group: SearchGroup }) {
  const { group } = props;
  return <>
    <div class="admin-group-heading">
      <h3>{group.name}</h3>
      <span class="admin-badge" data-available={group.enabled && group.connected}>
        {!group.enabled ? "已停用" : group.connected ? "可用" : "不可用"}
      </span>
      <span class="admin-note">{group.implicit ? "单引擎" : modeNames[group.mode]} · {group.bound_roles} 个角色使用</span>
    </div>
    <ol class="admin-group-flow" aria-label="搜索引擎顺序与返回条数">
      <For each={group.engines}>{(choice, index) => {
        const service = createMemo(() => props.services.find((item) => item.id === choice.service_id));
        return <li>
          <span class="admin-engine-index">{index() + 1}</span>
          <span>{service() ? engineLabel(service()!) : "引擎不存在"} · {choice.limit} 条</span>
        </li>;
      }}</For>
    </ol>
    <Show when={group.helper} fallback={<p class="admin-note">不使用辅助模型</p>}>{(helper) => {
      const model = createMemo(() => props.models.find((item) => item.id === helper().model_id));
      const provider = createMemo(() => props.providers.find((item) => item.key === model()?.provider));
      return <p class="admin-group-reader">
        <strong>辅助模型 · {model()?.display_name ?? helper().model_id}</strong>
        <span>{model() && `${provider()?.label ?? model()?.provider} · ${model()?.upstream_id} · ${model()?.protocol === "chatgpt_responses" ? "订阅" : "API"} · `}
          {helper().effort || "默认档位"} · {helper().threshold_tokens ? `满约 ${helper().threshold_tokens} token 整理` : "有资料即整理"}
          {` · 输出 ≤ ${helper().max_tokens} token · ${helper().fallback ? "失败时使用原结果" : "失败时停止"}`}
        </span>
      </p>;
    }}</Show>
    <p class="admin-note">
      {group.implicit ? `每轮搜索与读取共用 ${group.search_budget} 次` :
        `每轮搜索 ${group.search_budget} 次 · 读取网页 ${group.fetch_budget} 次 · ${group.degrade ? "允许部分失败" : "失败即停止"}`}
      {` · 最多 ${group.max_results} 条 · 单次超时 ${group.timeout_secs} 秒`}
    </p>
  </>;
}

function ServiceSummary(props: { service: SearchService }) {
  const { service } = props;
  return (
    <div>
      <h3>{service.name} <span class="admin-badge">{service.kind === "deepseek" ? "DeepSeek" : "GPT"}</span></h3>
      <p class="admin-note">
        {service.enabled ? "已启用" : "已停用"} · {service.supports_fetch ? "搜索与网页读取" : "搜索"}
        {service.kind === "gpt" && ` · 联网搜索模型：${service.model || "引擎默认"}`}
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
  const [selected, setSelected] = createSignal<Section>("搜索组合");
  const enabled = () => !!page.connection()?.saved.enabled;
  const section = createMemo(() => selected() === "搜索用量" || enabled() ? selected() : "连接设置");
  const custom = createMemo(() => page.groups().filter((group) => !group.implicit));
  const singles = createMemo(() => page.groups().filter((group) => group.implicit));
  const editing = () => !!page.editor() || !!page.groupEditor();
  onMount(() => void page.reload());

  function switchSection(next: Section) {
    if (section() === next || page.locked()) return;
    const form = page.connection();
    if (form?.dirty()) {
      if (!confirm("切换将丢弃未保存的连接设置和令牌，继续吗？")) return;
      form.reset();
    }
    setSelected(next);
  }
  function groupCard(group: SearchGroup) {
    const test = page.createTest(group);
    return (
      <article class="admin-card admin-group-card">
        <GroupSummary group={group} services={page.services()} models={page.models()} providers={page.providers()} />
        <div class="admin-actions">
          <Show when={!group.implicit} fallback={
            <button type="button" disabled={page.locked()} onClick={() => switchSection("搜索引擎")}>管理引擎</button>
          }>
            <button type="button" disabled={page.groupsDisabled()} onClick={() => page.editGroup(group)}>编辑组合</button>
          </Show>
          <button type="button" disabled={page.groupsDisabled()} onClick={() => page.editGroup(group, true)}>复制为新组合</button>
          <Show when={!group.implicit}>
            <button type="button" class="danger" disabled={page.groupsDisabled() || group.bound_roles > 0}
              title={group.bound_roles ? "请先在角色管理中解除绑定" : undefined}
              onClick={() => { if (confirm(`删除搜索组合「${group.name}」？不会删除引擎。`)) void page.removeGroup(group); }}>删除</button>
          </Show>
        </div>
        <SearchServiceTest service={group} test={test} services={page.services()} />
      </article>
    );
  }
  return (
    <div class="admin-search" data-saving={page.activity() === "delete"}>
      <div class="admin-search-sections" role="group" aria-label="搜索服务设置">
        <For each={sections}>{(item) => (
          <button type="button" aria-pressed={section() === item} disabled={page.locked() || (!enabled() && (item === "搜索组合" || item === "搜索引擎"))}
            onClick={() => switchSection(item)}>{item}</button>
        )}</For>
      </div>
      <Show when={section() === "连接设置"}>
        <SearchConnectionForm state={page} />
      </Show>
      <Show when={section() === "搜索用量"}>
        <SearchUsagePanel services={page.services()} models={page.models()} usage={page.usage} />
      </Show>
      <Show when={section() === "搜索组合" || section() === "搜索引擎"}>
        <section class="admin-search-services" aria-labelledby="search-directory-title">
          <div class="admin-section-heading">
            <div>
              <h2 id="search-directory-title">{section()}</h2>
              <Show when={section() === "搜索组合"} fallback={
                <p class="admin-note">引擎负责联网搜索。修改授权会影响使用它的所有组合，更新账号后请刷新目录。</p>
              }>
                <p class="admin-note">选择一个或多个引擎，可再用辅助模型整理结果。保存后在<a href="#roles">角色管理</a>中绑定。</p>
              </Show>
            </div>
            <Show when={!editing()}>
              <div class="admin-actions">
                <button type="button" disabled={page.locked()} onClick={() => void page.refresh()}>
                  {page.activity() === "refresh" ? "读取中…" : "刷新目录"}
                </button>
                <Show when={section() === "搜索组合" && page.services().length} fallback={
                  <button type="button" class="primary" disabled={page.catalogDisabled()}
                    onClick={() => { switchSection("搜索引擎"); page.edit(null); }}>新增搜索引擎</button>
                }>
                  <button type="button" class="primary" disabled={page.groupsDisabled()} onClick={() => page.editGroup(null)}>新建搜索组合</button>
                </Show>
              </div>
            </Show>
          </div>
          <Show when={page.catalogNotice()}><p class="admin-notice" role="status">{page.catalogNotice()}</p></Show>
          <Show when={page.catalogError()}><p class="admin-error" role="alert">{page.catalogError()}</p></Show>
          <Show when={page.deleteError()}><p class="admin-error" role="alert">{page.deleteError()}</p></Show>
          <Show when={section() === "搜索组合"}>
            <Show when={page.groupError()}><p class="admin-error" role="alert">{page.groupError()}</p></Show>
            <Show when={page.modelError()}><p class="admin-error" role="alert">{page.modelError()}</p></Show>
            <Show when={page.groupEditor()} keyed>{(editor) => (
              <SearchGroupEditor initial={editor.initial} copy={editor.copy} services={page.services()} models={page.models()}
                providers={page.providers()} timeout={page.connection()!.saved.timeout_secs} saving={page.activity() === "saveGroup"}
                onSave={page.saveGroup} onCancel={page.cancelGroup} />
            )}</Show>
            <Show when={!editing()}>
              <For each={custom()} fallback={
                <Show when={!page.groupsDisabled()}>
                  <p class="admin-card admin-note">{page.services().length
                    ? "还没有自定义组合。可新建组合，或复制下方的单引擎组合，再添加引擎和辅助模型。"
                    : "请先添加一个搜索引擎并设置授权，再创建组合。"}</p>
                </Show>
              }>{groupCard}</For>
              <Show when={singles().length}>
                <h3>单引擎组合 · 自动生成</h3>
                <p class="admin-note">沿用原有角色绑定和连接设置中的默认上限，不调用辅助模型。复制不会更改原绑定。</p>
                <For each={singles()}>{groupCard}</For>
              </Show>
            </Show>
          </Show>
          <Show when={section() === "搜索引擎"}>
            <Show when={page.editor()} keyed>{(editor) => (
              <SearchServiceEditor initial={editor.initial} saving={page.activity() === "saveService"}
                onSave={page.saveService} onCancel={page.cancel} />
            )}</Show>
            <Show when={!editing()}>
              <For each={page.services()} fallback={
                <Show when={!page.catalogDisabled()}><p class="admin-empty">尚未配置搜索引擎。</p></Show>
              }>{(service) => {
                const test = page.createTest(service);
                return (
                  <article class="admin-card">
                    <div class="admin-section-heading">
                      <ServiceSummary service={service} />
                      <div class="admin-actions">
                        <button type="button" disabled={page.catalogDisabled()} onClick={() => page.edit(service)}>编辑</button>
                        <button type="button" class="danger" disabled={page.catalogDisabled()}
                          onClick={() => { if (confirm(`删除搜索引擎「${service.name}」？仍被角色或组合使用的引擎不能删除。`)) void page.remove(service); }}>删除</button>
                      </div>
                    </div>
                    <SearchServiceTest service={service} test={test} services={page.services()} />
                  </article>
                );
              }}</For>
            </Show>
          </Show>
        </section>
      </Show>
    </div>
  );
}
