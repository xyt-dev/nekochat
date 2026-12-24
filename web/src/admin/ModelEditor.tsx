import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { errorMessage, type AdminApi, type ListedModel, type ModelDefaults, type ModelSpec, type Provider, type UpstreamModel } from "./api";
import {
  adoptMetadata, changeModelTarget, forProtocol, modelDraft, modelSpec, protocolFixed, subscriptionKey,
} from "./catalogForms";

type Reasoning = ModelSpec["reasoning"];

function ReasoningFields(props: {
  value: Reasoning;
  protocol: ModelSpec["protocol"];
  account?: ModelDefaults;
  custom: string;
  setCustom: (value: string) => void;
  update: (value: Reasoning) => void;
}) {
  const levels = createMemo(() => [...new Set([
    ...(props.account?.reasoning.levels ?? ["none", "minimal", "low", "medium", "high", "xhigh", "max"]),
    ...props.value.levels,
  ])]);

  function toggle(level: string, checked: boolean) {
    const current = props.value;
    props.update({
      style: current.style,
      levels: checked ? [...current.levels, level] : current.levels.filter((item) => item !== level),
      default: !checked && current.default === level ? null : current.default,
    });
  }

  function addLevel() {
    const level = props.custom.trim();
    if (level && !props.value.levels.includes(level)) toggle(level, true);
    props.setCustom("");
  }

  return (
    <>
      <label>思考方式
        <select name="reasoning-style" value={props.value.style} disabled={props.protocol === "chatgpt_responses"}
          onChange={(event) => props.update({ ...props.value, style: event.currentTarget.value as Reasoning["style"] })}>
          <option value="none">无思考</option>
          <option value="effort">reasoning_effort</option>
          <option value="deepseek" disabled={props.protocol !== "chat_completions"}>DeepSeek thinking</option>
        </select>
      </label>
      <Show when={props.value.style !== "none"}>
        <label>默认思考档位
          <select name="reasoning-default" value={props.value.default ?? ""}
            onChange={(event) => props.update({ ...props.value, default: event.currentTarget.value || null })}>
            <option value="">使用上游默认</option>
            <For each={props.value.levels}>{(level) => <option value={level} selected={props.value.default === level}>{level}</option>}</For>
          </select>
        </label>
        <div class="admin-field-heading">
          <p class="admin-note">勾选支持的档位，取消勾选即可移除。</p>
          <div class="admin-actions" role="group" aria-label="支持的思考档位">
            <For each={levels()}>{(level) => (
              <label class="admin-check">
                <input type="checkbox" name={`reasoning-level-${level}`} checked={props.value.levels.includes(level)}
                  onChange={(event) => toggle(level, event.currentTarget.checked)} />
                {level}
                <Show when={props.account && !props.account.reasoning.levels.includes(level)}>（当前账号不支持，请取消）</Show>
              </label>
            )}</For>
          </div>
        </div>
        <Show when={props.protocol !== "chatgpt_responses"}>
          <div class="admin-field-heading admin-toolbar">
            <label>自定义档位
              <input name="custom-reasoning-level" value={props.custom}
                onInput={(event) => props.setCustom(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); addLevel(); }
                }} />
            </label>
            <button type="button" disabled={!props.custom.trim()} onClick={addLevel}>添加档位</button>
          </div>
        </Show>
      </Show>
    </>
  );
}

function MetadataPreview(props: { item: UpstreamModel; apply: (onlyPrice: boolean) => void }) {
  const item = props.item;
  const model = item.defaults!;
  const price = model.price;
  const published = price.cached_in !== null || price.uncached_in !== null || price.output !== null;
  return (
    <div class="admin-field-heading">
      <p>{model.display_name} · 上下文 {model.context_window?.toLocaleString() ?? "未知"} · {model.vision ? "支持图片" : "无图片输入"}</p>
      <p class="admin-note">
        思考：{model.reasoning.levels.join(" / ") || "无"} · 获取时间：
        {item.fetched_at_ms != null ? new Date(item.fetched_at_ms).toLocaleString() : "刚刚"}
      </p>
      <Show when={model.protocol !== "chatgpt_responses"}>
        <p class="admin-note">
          缓存输入 {price.cached_in ?? "未知"} · 无缓存输入 {price.uncached_in ?? "未知"} · 输出 {price.output ?? "未知"}（USD / 百万 token）
        </p>
        <Show when={item.price_source}>{(source) => (
          <p class="admin-note">价格来源：<a href={source()} target="_blank" rel="noopener noreferrer">{source()}</a></p>
        )}</Show>
        <p class="admin-note">未公布的单价与上下文不会覆盖已有设置。</p>
      </Show>
      <div class="admin-actions">
        <button type="button" onClick={() => props.apply(false)}>{published ? "采用名称、能力与价格" : "采用名称与能力"}</button>
        <Show when={published}><button type="button" onClick={() => props.apply(true)}>仅采用价格</button></Show>
      </div>
    </div>
  );
}

export function ModelEditor(props: {
  api: AdminApi;
  providers: Provider[];
  initial: ModelSpec;
  modelId: string | null;
  onSaved: (model: ListedModel) => Promise<void>;
  onCancel: () => void;
}) {
  const initial = props.initial;
  const [draft, setDraft] = createStore(modelDraft(initial, props.providers.find((item) => item.key === initial.provider)));
  const [custom, setCustom] = createSignal("");
  const [metadata, setMetadata] = createSignal<UpstreamModel>();
  // Only a directory entry advertises account limits. An edited listing stores a user's preferences.
  const [account, setAccount] = createSignal<ModelDefaults | undefined>(
    !props.modelId && initial.provider === subscriptionKey && initial.upstream_id ? initial : undefined,
  );
  const [pending, setPending] = createSignal<"fetch" | "save">();
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [dirty, setDirty] = createSignal(false);
  const site = createMemo(() => props.providers.find((item) => item.key === draft.provider));
  const connected = createMemo(() => !!site() && site()?.connected !== false);
  const fixed = createMemo(() => protocolFixed(site()));
  const subscription = () => draft.provider === subscriptionKey;
  const originalListing = () => !!props.modelId && initial.provider === draft.provider
    && initial.upstream_id === draft.upstream_id.trim();
  const needAccount = () => subscription() && !account() && !originalListing();
  const incompatible = createMemo(() => {
    const limits = account();
    if (!limits) return false;
    return (draft.vision && !limits.vision) || draft.reasoning.style !== limits.reasoning.style
      || draft.reasoning.levels.some((level) => !limits.reasoning.levels.includes(level));
  });
  let heading!: HTMLHeadingElement;
  let disposed = false;
  onMount(() => heading.focus());
  onCleanup(() => { disposed = true; });

  function target(provider: Provider, id: string) {
    if (provider.key !== draft.provider || id.trim() !== draft.upstream_id.trim()) {
      setMetadata(undefined);
      setAccount(undefined);
      setError("");
      setNotice("");
      setCustom("");
    }
    setDraft(changeModelTarget(draft, provider, id));
  }

  function protocol(next: ModelSpec["protocol"]) {
    setDraft({ protocol: next, reasoning: forProtocol(draft.reasoning, next) });
  }

  async function fetchMetadata() {
    if (pending() || disposed || !connected() || !draft.upstream_id.trim()) return;
    setPending("fetch");
    setError("");
    setNotice("");
    setMetadata(undefined);
    try {
      const rows = await props.api.directory(draft.provider);
      if (disposed) return;
      const found = rows.find((row) => row.upstream_id === draft.upstream_id.trim());
      if (!found?.defaults) throw new Error("目录中没有此模型的信息，请核对站点和模型 ID");
      if (!found.supported) throw new Error("暂不支持此模型所需的协议");
      setMetadata(found);
      if (subscription()) setAccount(found.defaults);
    } catch (failure) {
      if (!disposed) setError(errorMessage(failure));
    } finally {
      if (!disposed) setPending(undefined);
    }
  }

  function apply(onlyPrice: boolean) {
    const defaults = metadata()?.defaults;
    if (!defaults) return;
    if (!onlyPrice) setCustom("");
    setDraft(adoptMetadata(draft, defaults, onlyPrice));
    setDirty(true);
    setError("");
    setNotice("已填入所选信息，保存后生效。");
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (pending() || disposed || !connected() || needAccount() || incompatible()) return;
    setPending("save");
    setError("");
    setNotice("");
    let saved: ListedModel;
    try {
      if (draft.reasoning.style !== "none" && custom().trim()) throw new Error("请先添加自定义档位或清空输入");
      saved = await props.api.saveModel(props.modelId, modelSpec(draft));
    } catch (failure) {
      if (!disposed) { setError(errorMessage(failure)); setPending(undefined); }
      return;
    }
    if (!disposed) setDirty(false);
    await props.onSaved(saved);
  }

  return (
    <section class="admin-card admin-editor" aria-labelledby="model-editor-title" data-dirty={dirty()} aria-busy={!!pending()}>
      <h2 id="model-editor-title" ref={heading} tabIndex={-1}>{props.modelId ? "编辑模型" : "上架模型"}</h2>
      <form onSubmit={(event) => void save(event)} onInput={() => setDirty(true)}>
        <fieldset disabled={!!pending()}>
          <div class="admin-form-grid">
            <label>提供商
              <select name="model-provider" required value={draft.provider} onChange={(event) => {
                const next = props.providers.find((item) => item.key === event.currentTarget.value);
                if (next) target(next, draft.upstream_id);
              }}>
                <Show when={!site()}><option value={draft.provider} disabled>{draft.provider}（已删除）</option></Show>
                <For each={props.providers}>{(item) => (
                  <option value={item.key} selected={item.key === draft.provider} disabled={item.connected === false}>
                    {item.label} · {item.key}{item.connected === false ? "（未连接）" : ""}
                  </option>
                )}</For>
              </select>
            </label>
            <label>上游模型 ID
              <input name="upstream-id" required value={draft.upstream_id} disabled={!connected()}
                onInput={(event) => target(site()!, event.currentTarget.value)} />
              <Show when={props.modelId && !originalListing()}>
                <small>换站点或模型后，请重新核对上下文和单价。</small>
              </Show>
            </label>
            <div class="admin-field-heading admin-actions">
              <button type="button" disabled={!connected() || !draft.upstream_id.trim()} onClick={() => void fetchMetadata()}>
                {pending() === "fetch" ? "获取中…" : "获取模型信息与价格"}
              </button>
              <Show when={!connected()}><span class="admin-note">请选择已连接的提供商。</span></Show>
              <Show when={subscription() && !account()}>
                <span class="admin-note">{needAccount() ? "请先获取当前账号的模型能力。" : "获取模型信息可查看当前账号支持的图片与思考选项，不会覆盖已保存的设置。"}</span>
              </Show>
            </div>
            <Show when={metadata()} keyed>{(item) => <MetadataPreview item={item} apply={apply} />}</Show>
            <Show when={incompatible()}>
              <div class="admin-field-heading">
                <p class="admin-note">当前设置超出账号支持的能力。可按目录更新图片和思考设置，保留自定义名称、上下文和排序。</p>
                <button type="button" onClick={() => {
                  const limits = account()!;
                  setDraft({ vision: limits.vision, reasoning: { ...limits.reasoning, levels: [...limits.reasoning.levels] } });
                  setDirty(true);
                }}>仅更新能力</button>
              </div>
            </Show>
            <label>显示名
              <input name="display-name" required value={draft.display_name}
                onInput={(event) => setDraft("display_name", event.currentTarget.value)} />
            </label>
            <label>排序（小数值在前）
              <input name="model-sort" type="number" step="1" required value={draft.sort}
                onInput={(event) => setDraft("sort", event.currentTarget.value)} />
            </label>
          </div>
          <h3>协议与能力</h3>
          <div class="admin-form-grid">
            <label>协议
              <select name="model-protocol" value={draft.protocol} disabled={fixed()}
                onChange={(event) => protocol(event.currentTarget.value as ModelSpec["protocol"])}>
                <option value="chat_completions">Chat Completions</option>
                <option value="responses">Responses（API Key）</option>
                <option value="chatgpt_responses" disabled={!subscription()}>ChatGPT Responses（官方订阅）</option>
              </select>
              <Show when={fixed()}><small>由官方站点和模型 ID 决定。</small></Show>
            </label>
            <label>上下文窗口（token）
              <input name="context-window" type="text" list="model-context-presets" value={draft.context_window}
                onInput={(event) => setDraft("context_window", event.currentTarget.value)} />
              <datalist id="model-context-presets">
                <For each={["8K", "16K", "32K", "64K", "128K", "200K", "256K", "1M", "2M"]}>{(size) => <option value={size} />}</For>
              </datalist>
              <small>留空为未知。K = 1,000，M = 1,000,000。</small>
            </label>
            <Show when={!needAccount()}>
              <label class="admin-check admin-field-heading">
                <input name="vision" type="checkbox" checked={draft.vision} disabled={account()?.vision === false && !draft.vision}
                  onChange={(event) => setDraft("vision", event.currentTarget.checked)} />
                支持图片输入
                <Show when={account()?.vision === false && draft.vision}>（当前账号不支持，请取消）</Show>
              </label>
              <ReasoningFields value={draft.reasoning} protocol={draft.protocol} account={account()}
                custom={custom()} setCustom={setCustom}
                update={(value) => { setDraft("reasoning", value); setDirty(true); }} />
            </Show>
          </div>
          <Show when={!subscription()} fallback={<p class="admin-note">订阅费用未知，不使用 API 单价。</p>}>
            <details>
              <summary>API 计费单价（USD / 百万 token）</summary>
              <p class="admin-note">留空为未知，0 表示免费。思考 token 按输出单价计费。</p>
              <div class="admin-form-grid">
                <label>缓存输入
                  <input name="price-cached" inputmode="decimal" value={draft.price.cached_in}
                    onInput={(event) => setDraft("price", "cached_in", event.currentTarget.value)} />
                </label>
                <label>无缓存输入
                  <input name="price-uncached" inputmode="decimal" value={draft.price.uncached_in}
                    onInput={(event) => setDraft("price", "uncached_in", event.currentTarget.value)} />
                </label>
                <label>输出
                  <input name="price-output" inputmode="decimal" value={draft.price.output}
                    onInput={(event) => setDraft("price", "output", event.currentTarget.value)} />
                </label>
              </div>
            </details>
          </Show>
        </fieldset>
        <Show when={notice()}><p role="status" class="admin-notice">{notice()}</p></Show>
        <Show when={error()}><p role="alert" class="admin-error">{error()}</p></Show>
        <div class="admin-actions">
          <button class="primary" type="submit" disabled={!!pending() || !connected() || needAccount() || incompatible()}>
            {pending() === "save" ? "保存中…" : "保存模型"}
          </button>
          <button type="button" disabled={!!pending()} onClick={() => {
            if (!dirty() || confirm("放弃未保存的模型设置？")) props.onCancel();
          }}>取消</button>
        </div>
      </form>
    </section>
  );
}
