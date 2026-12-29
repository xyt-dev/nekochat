import { createMemo, createSignal, For, Index, onMount, Show } from "solid-js";
import { AdminError, type SearchGroup, type SearchGroupSpec, type SearchMode } from "./api";
import { bindingIssue, effortLevels } from "./characterDraft";
import { createGroupDraft, engineLabel, modeNames, type GroupDirectory } from "./searchGroups";

const modes: SearchMode[] = ["parallel", "sequential", "fallback"];
const descriptions = {
  parallel: "同时请求全部引擎，等待时间较短。",
  sequential: "按顺序逐个请求全部引擎。",
  fallback: "按顺序搜索，凑足 3 条不同来源或达到合并上限即停止。",
};

export function SearchGroupEditor(props: GroupDirectory & {
  initial: SearchGroup | null;
  copy: boolean;
  saving: boolean;
  timeout: number;
  onSave: (body: SearchGroupSpec) => Promise<void>;
  onCancel: () => void;
}) {
  const { initial, copy } = props;
  const form = createGroupDraft(initial, copy, props);
  const { value, update } = form;
  const [error, setError] = createSignal("");
  const choices = createMemo(() => value().engines);
  const available = createMemo(() => props.services.filter((item) => !choices().some((entry) => entry.service_id === item.id)));
  const model = createMemo(() => props.models.find((item) => item.id === value().model_id));
  const levels = createMemo(() => effortLevels(model()));
  const staleEffort = () => !!value().effort && !levels().includes(value().effort);
  let nameField!: HTMLInputElement;
  onMount(() => {
    nameField.focus();
    if (copy) nameField.select();
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (props.saving) return;
    setError("");
    let body: SearchGroupSpec;
    try { body = form.payload(); }
    catch (failure) { setError((failure as Error).message); return; }
    if (!copy && initial?.bound_roles && !confirm(`本次更改会影响 ${initial.bound_roles} 个角色的后续搜索，可能改变数据接收方和费用。确认保存吗？`)) return;
    try { await props.onSave(body); }
    catch (failure) {
      setError(failure instanceof AdminError && failure.status === 409
        ? "组合名称或绑定冲突，请检查名称和角色绑定。"
        : "未能确认保存。请检查引擎、辅助模型和档位是否可用，提交前先核对目录。");
    }
  }

  return (
    <section class="admin-card admin-group-editor" aria-labelledby="group-editor-title">
      <h2 id="group-editor-title">{copy ? "复制搜索组合" : initial ? "编辑搜索组合" : "新建搜索组合"}</h2>
      <Show when={copy}>
        <p class="admin-note">副本不继承角色绑定。搜索与网页读取分别计数，请核对每轮上限。</p>
      </Show>
      <form class="admin-editor" data-dirty={form.dirty()} aria-busy={props.saving} onSubmit={(event) => void submit(event)}>
        <fieldset disabled={props.saving}>
          <div class="admin-form-grid">
            <label>组合名称
              <input ref={nameField} name="search-group-name" required value={value().name} placeholder="例如：新闻交叉验证"
                onInput={(event) => update({ name: event.currentTarget.value })} />
            </label>
            <label class="admin-check">
              <input name="search-group-enabled" type="checkbox" checked={value().enabled}
                onChange={(event) => update({ enabled: event.currentTarget.checked })} />
              启用此组合
            </label>
          </div>

          <h4>搜索引擎与顺序 · {choices().length} / 8</h4>
          <p class="admin-note">搜索词会发给实际调用的引擎，每个引擎分别计费或消耗订阅额度。每次搜索后合并并去重。</p>
          <ol class="admin-engine-list">
            <Index each={choices()}>{(choice, index) => {
              const service = createMemo(() => props.services.find((item) => item.id === choice().service_id));
              const max = () => service()?.kind === "gpt" ? 10 : 50;
              return (
                <li>
                  <div class="admin-engine-title">
                    <span class="admin-engine-index">{index + 1}</span>
                    <span>{service() ? engineLabel(service()!) : `引擎不存在 · ${choice().service_id}`}</span>
                  </div>
                  <label>返回条数（1–{max()}）
                    <input name={`search-engine-limit-${index}`} type="number" min="1" max={max()} required value={choice().limit}
                      onInput={(event) => form.limit(index, event.currentTarget.value)} />
                  </label>
                  <div class="admin-actions">
                    <button type="button" disabled={!index} aria-label={`上移第 ${index + 1} 个引擎`} onClick={() => form.move(index, -1)}>上移</button>
                    <button type="button" disabled={index === choices().length - 1} aria-label={`下移第 ${index + 1} 个引擎`} onClick={() => form.move(index, 1)}>下移</button>
                    <button type="button" class="danger" aria-label={`移除第 ${index + 1} 个引擎`} onClick={() => form.remove(index)}>移除</button>
                  </div>
                </li>
              );
            }}</Index>
          </ol>
          <label>添加搜索引擎
            <select name="search-group-add-engine" disabled={!available().length || choices().length >= 8}
              onChange={(event) => {
                const id = event.currentTarget.value;
                event.currentTarget.value = "";
                form.add(id);
              }}>
              <option value="">{choices().length >= 8 ? "已达到 8 个引擎上限" : !available().length ? "已添加全部引擎" : "选择已有引擎…"}</option>
              <For each={available()}>{(item) => <option value={item.id}>{engineLabel(item)}</option>}</For>
            </select>
          </label>
          <div class="admin-mode-options" role="radiogroup" aria-label="搜索方式">
            <For each={modes}>{(mode) => (
              <label classList={{ selected: value().mode === mode }}>
                <span><input type="radio" name="search-group-mode" value={mode} checked={value().mode === mode}
                  onChange={() => update({ mode })} />{modeNames[mode]}</span>
                <span class="admin-note">{descriptions[mode]}</span>
              </label>
            )}</For>
          </div>
          <label class="admin-check">
            <input type="checkbox" name="search-group-degrade" checked={value().degrade}
              onChange={(event) => update({ degrade: event.currentTarget.checked })} />
            部分引擎不可用或失败时，继续使用其他引擎的结果
          </label>

          <h4>结果与调用上限</h4>
          <p class="admin-note">一次搜索每调用一个引擎就计一次，失败也计入。每轮搜索次数至少要覆盖全部引擎。读取网页设为 0 即关闭。</p>
          <div class="admin-form-grid admin-group-budgets">
            <label>合并后最多返回（1–50 条）
              <input name="search-group-results" type="number" required min="1" max="50" value={value().max_results}
                onInput={(event) => update({ max_results: event.currentTarget.value })} />
            </label>
            <label>每轮搜索（{choices().length || 1}–16 次）
              <input name="search-group-search-budget" type="number" required min={choices().length || 1} max="16" value={value().search_budget}
                onInput={(event) => update({ search_budget: event.currentTarget.value })} />
            </label>
            <label>每轮读取网页（0–16 次）
              <input name="search-group-fetch-budget" type="number" required min="0" max="16" value={value().fetch_budget}
                onInput={(event) => update({ fetch_budget: event.currentTarget.value })} />
            </label>
            <label>单次请求超时（1–120 秒）
              <input name="search-group-timeout" type="number" required min="1" max="120" value={value().timeout_secs}
                onInput={(event) => update({ timeout_secs: event.currentTarget.value })} />
            </label>
          </div>
          <p class="admin-note">实际超时不超过连接设置中的 {props.timeout} 秒。只有支持网页读取的引擎能读取原文。</p>

          <div class="admin-search-helper">
            <label class="admin-check">
              <input type="checkbox" name="search-helper-enabled" checked={value().useHelper}
                disabled={!props.models.length && !value().useHelper}
                onChange={(event) => update({ useHelper: event.currentTarget.checked })} />
              <strong>使用辅助模型整理结果</strong>
            </label>
            <p class="admin-note">辅助模型只整理已有来源，不负责联网搜索，也不会替换角色模型。启用后会向所选模型发送搜索词和检索资料，不发送角色设定或对话历史，并单独计费或消耗订阅额度。</p>
            <Show when={!props.models.length}><p class="admin-note">没有可选模型，请先在<a href="#models">模型库</a>中添加。</p></Show>
            <Show when={value().useHelper}>
              <div class="admin-form-grid">
                <label>辅助模型 · 来自模型库
                  <select name="search-helper-model" required value={value().model_id}
                    onChange={(event) => update({ model_id: event.currentTarget.value, effort: "" })}>
                    <option value="" selected={!value().model_id}>选择辅助模型…</option>
                    <Show when={value().model_id && !model()}><option value={value().model_id} selected disabled>原模型不可用</option></Show>
                    <For each={props.models}>{(item) => {
                      const issue = bindingIssue(item.id, item, props.providers);
                      const provider = props.providers.find((entry) => entry.key === item.provider);
                      return <option value={item.id} selected={value().model_id === item.id} disabled={!!issue}>
                        {provider?.label ?? item.provider} · {item.display_name} · {item.upstream_id}{issue && `（${issue}）`}
                      </option>;
                    }}</For>
                  </select>
                </label>
                <label>辅助模型思考档位
                  <select name="search-helper-effort" value={value().effort} disabled={!levels().length && !staleEffort()}
                    onChange={(event) => update({ effort: event.currentTarget.value })}>
                    <option value="" selected={!value().effort}>模型默认{model()?.reasoning.default ? `（${model()?.reasoning.default}）` : ""}</option>
                    <Show when={staleEffort()}><option value={value().effort} selected disabled>{value().effort}（不支持）</option></Show>
                    <For each={levels()}>{(level) => <option value={level} selected={value().effort === level}>{level}</option>}</For>
                  </select>
                </label>
                <label>整理阈值（0–64000 token）
                  <input name="search-helper-threshold" type="number" required min="0" max="64000" value={value().threshold_tokens}
                    onInput={(event) => update({ threshold_tokens: event.currentTarget.value })} />
                </label>
                <label>最大输出（64–8192 token）
                  <input name="search-helper-max-tokens" type="number" required min="64" max="8192" value={value().max_tokens}
                    onInput={(event) => update({ max_tokens: event.currentTarget.value })} />
                </label>
              </div>
              <p class="admin-note">资料量估算达到阈值才整理；设为 0 时，只要有资料就整理。{model() && (model()?.protocol === "chatgpt_responses" ? "该模型消耗 ChatGPT 订阅额度。" : "该模型使用 API 站点授权。")}</p>
              <label>整理提示词（可选，最多 4000 个字符）
                <textarea name="search-helper-prompt" rows="3" placeholder="留空使用默认提示词。请勿填写密钥或个人信息。" value={value().prompt}
                  onInput={(event) => update({ prompt: event.currentTarget.value })} />
              </label>
              <label class="admin-check">
                <input type="checkbox" name="search-helper-fallback" checked={value().fallback}
                  onChange={(event) => update({ fallback: event.currentTarget.checked })} />
                整理失败时改用原始搜索结果，不切换其他模型
              </label>
            </Show>
          </div>
        </fieldset>
        <Show when={error()}><p class="admin-error" role="alert">{error()}</p></Show>
        <div class="admin-actions">
          <button type="submit" class="primary" disabled={props.saving || (!copy && !form.dirty())}>
            {props.saving ? "保存中…" : "保存组合"}
          </button>
          <button type="button" disabled={props.saving}
            onClick={() => { if (!form.dirty() || confirm("放弃未保存的搜索组合吗？")) props.onCancel(); }}>取消</button>
        </div>
      </form>
    </section>
  );
}
