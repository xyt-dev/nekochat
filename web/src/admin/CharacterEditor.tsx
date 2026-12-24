import { createMemo, createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";
import { BackgroundImage } from "../components/BackgroundImage";
import { localImageUrl } from "../localImages";
import { AdminError, errorMessage, type AdminApi, type Character, type CharacterRecipe, type ListedModel,
  type Provider, type ResourcePack, type SearchService } from "./api";
import { AvatarInput } from "./AvatarInput";
import { PackPreview } from "./ResourcePacks";
import {
  bindingIssue, characterDraft, characterRecipe, clearConflicts, effortLevels, missingPacks, NUMBER_FIELDS,
  parameterConflicts, supportsNumber, supportsStop, type CharacterDraft,
} from "./characterDraft";

interface DraftControls {
  draft: CharacterDraft;
  change: (patch: Partial<CharacterDraft>) => void;
}

function SearchBinding(props: {
  api: AdminApi;
  initial: string;
  value: string;
  onChange: (id: string) => void;
}) {
  const [services, setServices] = createSignal<SearchService[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const controller = new AbortController();
  const originalMissing = createMemo(() => props.initial && !services().some((item) => item.id === props.initial));
  const current = createMemo(() => services().find((item) => item.id === props.value));

  async function load() {
    if (controller.signal.aborted || loading()) return;
    setLoading(true);
    setFailed(false);
    try {
      const result = await props.api.searchServices(controller.signal);
      if (!controller.signal.aborted) setServices(result);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  onMount(() => void load());
  onCleanup(() => controller.abort());

  return (
    <div>
      <label>
        搜索服务
        <select name="character-search-service" value={props.value} onChange={(event) => props.onChange(event.currentTarget.value)}>
          <option value="" selected={!props.value}>不使用搜索</option>
          <Show when={originalMissing()}>
            <option value={props.initial} selected={props.value === props.initial}>保留原绑定 · {props.initial}</option>
          </Show>
          <For each={services()}>{(service) => (
            <option
              value={service.id} selected={props.value === service.id}
              disabled={service.id !== props.initial && (!service.enabled || !service.connected)}
            >
              {service.name} · {service.kind === "deepseek" ? "DeepSeek" : "GPT"}
              {!service.enabled ? "（已停用）" : !service.connected ? "（未授权）" : ""}
            </option>
          )}</For>
        </select>
      </label>
      <Show when={loading()}><p class="admin-note" role="status">正在读取搜索服务…</p></Show>
      <Show when={failed()}>
        <div class="admin-actions">
          <span class="admin-note" role="status">搜索目录暂不可用，仍可编辑角色。</span>
          <button type="button" onClick={() => void load()}>重试读取</button>
        </div>
      </Show>
      <Show when={!loading() && props.value && (!current()?.enabled || !current()?.connected)}>
        <p class="admin-note">当前服务不可用或状态未知。选择「不使用搜索」才会解除绑定。</p>
      </Show>
    </div>
  );
}

function GenerationOptions(props: DraftControls & { model: ListedModel | undefined }) {
  const levels = createMemo(() => effortLevels(props.model));
  const unsupportedEffort = () => !!props.draft.effort && !levels().includes(props.draft.effort);
  const fields = createMemo(() => NUMBER_FIELDS.filter(({ key }) => supportsNumber(key, props.model)));
  const stops = createMemo(() => props.draft.stop.length ? props.draft.stop : [""]);

  return (
    <details>
      <summary>生成参数</summary>
      <p class="admin-note">
        留空使用模型默认值。
        {props.model?.protocol === "chatgpt_responses" ? "ChatGPT 订阅只支持思考档位。"
          : props.model?.protocol === "responses" ? "Responses 不支持随机种子、惩罚和停止序列。" : ""}
      </p>
      <div class="admin-form-grid">
        <label>
          思考档位
          <select
            name="character-effort" value={props.draft.effort} disabled={!levels().length && !unsupportedEffort()}
            onChange={(event) => props.change({ effort: event.currentTarget.value })}
          >
            <option value="" selected={!props.draft.effort}>
              模型默认{props.model?.reasoning.default ? `（${props.model.reasoning.default}）` : ""}
            </option>
            <Show when={unsupportedEffort()}>
              <option value={props.draft.effort} selected disabled>{props.draft.effort}（不支持）</option>
            </Show>
            <For each={levels()}>{(level) => <option value={level} selected={props.draft.effort === level}>{level}</option>}</For>
          </select>
        </label>
        <For each={fields()}>{(field) => (
          <label>
            {field.label}
            <input
              name={`character-${field.key}`} type="number" min={field.min} max={field.max} step={field.step}
              value={props.draft[field.key]} onInput={(event) => props.change({ [field.key]: event.currentTarget.value })}
            />
          </label>
        )}</For>
      </div>
      <Show when={supportsStop(props.model)}>
        <p class="admin-note">最多 4 条停止序列。每栏一条，保留空格和换行。</p>
        <Index each={stops()}>{(stop, index) => (
          <label>
            停止序列 {index + 1}
            <textarea
              name="character-stop" rows="2" value={stop()}
              onInput={(event) => {
                const values = stops().slice();
                values[index] = event.currentTarget.value;
                props.change({ stop: values });
              }}
            />
          </label>
        )}</Index>
        <Show when={stops().length < 4}>
          <button type="button" onClick={() => props.change({ stop: [...stops(), ""] })}>添加停止序列</button>
        </Show>
      </Show>
    </details>
  );
}

function Appearance(props: DraftControls & {
  api: AdminApi;
  disabled: boolean;
  onUploading: (busy: boolean) => void;
  onOpen: (element: HTMLDetailsElement) => void;
}) {
  const [uploading, setUploading] = createSignal(false);
  const [error, setError] = createSignal("");
  let disposed = false;
  onCleanup(() => { disposed = true; });

  async function upload(file: File) {
    if (disposed || props.disabled) return;
    if (!["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"].includes(file.type) ||
        !file.size || file.size > 5 * 1024 * 1024) {
      setError("请选择不超过 5 MiB 的 PNG、JPEG、WebP、GIF 或 AVIF 图片");
      return;
    }
    setError("");
    setUploading(true);
    props.onUploading(true);
    try {
      const result = await props.api.uploadBackground(file);
      if (disposed) return;
      const url = localImageUrl(result.url);
      if (url?.startsWith("/api/backgrounds/")) props.change({ background: url });
      else setError("未收到有效的本站背景，请重新上传");
    } catch {
      if (!disposed) setError("背景上传失败，请检查图片后重试");
    } finally {
      if (!disposed) {
        setUploading(false);
        props.onUploading(false);
      }
    }
  }

  return (
    <details ref={(element) => props.onOpen(element)}>
      <summary>头像与背景</summary>
      <AvatarInput
        api={props.api} name="character-avatar" value={props.draft.avatar} disabled={props.disabled}
        onChange={(avatar) => props.change({ avatar })} onUploading={props.onUploading}
      />
      <label>
        上传背景
        <input
          type="file" name="character-background" accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
      </label>
      <p class="admin-note">PNG、JPEG、WebP、GIF 或 AVIF，最大 5 MiB。也可从资源包选择背景。</p>
      <Show when={uploading()}><p role="status">正在上传背景…</p></Show>
      <Show when={error()}><p class="admin-error" role="alert">{error()}</p></Show>
      <Show when={props.draft.background}>
        <div class="admin-form-grid">
          <label>
            背景位置
            <select
              name="character-background-position" value={props.draft.position}
              onChange={(event) => props.change({ position: event.currentTarget.value as CharacterDraft["position"] })}
            >
              <option value="center">居中</option>
              <option value="right">偏右（手机居中）</option>
            </select>
          </label>
          <label>
            背景不透明度：{Math.round(props.draft.opacity * 100)}%
            <input
              name="character-background-opacity" type="range" min="0" max="1" step="0.01" value={props.draft.opacity}
              onInput={(event) => props.change({ opacity: Number(event.currentTarget.value) })}
            />
          </label>
        </div>
        <div class="admin-background-preview">
          <div class="admin-background-stage">
            <BackgroundImage
              background={{ url: props.draft.background, opacity: props.draft.opacity, position: props.draft.position }}
              alt="角色背景预览"
            />
          </div>
          <button type="button" onClick={() => {
            props.change({ background: "", opacity: 0.15, position: "center" });
            setError("");
          }}>清除背景</button>
        </div>
      </Show>
    </details>
  );
}

function ResourceOptions(props: DraftControls & { packs: ResourcePack[]; onChooseBackground: (url: string) => void }) {
  return (
    <details>
      <summary>资源包与表情 · 已授权 {props.draft.packs.length} 个</summary>
      <p class="admin-note">勾选后，角色可使用包内的静态指引和表情。选作背景不会自动授权。</p>
      <For each={props.packs} fallback={<p class="admin-note">没有已加载的本地资源包。</p>}>{(pack) => (
        <div class="admin-role-pack">
          <label class="admin-check">
            <input
              type="checkbox" name="character-resource-pack" value={pack.id} checked={props.draft.packs.includes(pack.id)}
              onChange={(event) => props.change({
                packs: event.currentTarget.checked ? [...props.draft.packs, pack.id] : props.draft.packs.filter((id) => id !== pack.id),
              })}
            />
            {pack.name}（{pack.sticker_count ? `${pack.sticker_count} 张` : "指令包"}）
          </label>
          <p class="admin-note">{pack.description}</p>
          <Show when={pack.sticker_count > 0}>
            <PackPreview pack={pack} onChooseBackground={props.onChooseBackground} />
          </Show>
        </div>
      )}</For>
      <div class="admin-form-grid">
        <label>
          表情身份
          <select
            name="character-sticker-identity" value={props.draft.identity}
            onChange={(event) => props.change({ identity: event.currentTarget.value as CharacterDraft["identity"] })}
          >
            <option value="neutral">中立引用</option>
            <option value="self">角色本人</option>
          </select>
        </label>
        <label>
          表情频率
          <select
            name="character-sticker-frequency" value={props.draft.frequency}
            onChange={(event) => props.change({ frequency: event.currentTarget.value as CharacterDraft["frequency"] })}
          >
            <option value="rare">偶尔</option>
            <option value="normal">适中</option>
            <option value="often">经常</option>
          </select>
        </label>
      </div>
    </details>
  );
}

export function CharacterEditor(props: {
  api: AdminApi;
  initial: Character | null;
  models: ListedModel[];
  providers: Provider[];
  packs: ResourcePack[];
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const initial = characterDraft(props.initial);
  const [draft, setDraft] = createSignal(initial);
  const [busy, setBusy] = createSignal(false);
  const [uploading, setUploading] = createSignal(false);
  const [error, setError] = createSignal("");
  const blocked = () => busy() || uploading();
  const keys = Object.keys(initial) as (keyof CharacterDraft)[];
  const dirty = createMemo(() => keys.some((key) => {
    const current = draft()[key];
    const original = initial[key];
    if (Array.isArray(current) && Array.isArray(original)) {
      return current.length !== original.length || current.some((value, i) => value !== original[i]);
    }
    return current !== original;
  }));
  const modelId = createMemo(() => draft().modelId);
  const model = createMemo(() => props.models.find((item) => item.id === modelId()));
  const issue = createMemo(() => bindingIssue(modelId(), model(), props.providers));
  const conflicts = createMemo(() => parameterConflicts(draft(), model()));
  const packIds = createMemo(() => draft().packs);
  const unavailable = createMemo(() => missingPacks(packIds(), props.packs));
  const cannotSave = () => !!(modelId() && issue()) || !!conflicts().length || !!unavailable().length;
  let nameField!: HTMLInputElement;
  let appearance!: HTMLDetailsElement;
  let disposed = false;
  onMount(() => nameField.focus());
  onCleanup(() => { disposed = true; });

  function change(patch: Partial<CharacterDraft>) {
    setError("");
    setDraft((current) => ({ ...current, ...patch }));
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (blocked() || disposed || cannotSave()) return;
    setError("");
    let recipe: CharacterRecipe;
    try {
      recipe = characterRecipe(draft(), props);
    } catch (failure) {
      setError(errorMessage(failure));
      return;
    }
    setBusy(true);
    try {
      await props.api.saveCharacter(props.initial?.id ?? null, recipe);
    } catch (failure) {
      if (!disposed) {
        setError(failure instanceof AdminError && failure.status === 409
          ? "角色名称已存在，请更换内部名称。"
          : "未能确认保存结果，请检查模型、搜索服务和图片是否仍可用。");
        setBusy(false);
      }
      return;
    }
    await props.onSaved();
  }

  return (
    <section class="admin-card admin-editor" aria-labelledby="character-editor-title" data-dirty={dirty()} aria-busy={blocked()}>
      <h3 id="character-editor-title">{props.initial ? "编辑角色" : "新增角色"}</h3>
      <form onSubmit={(event) => void save(event)}>
        <fieldset disabled={blocked()}>
          <div class="admin-form-grid">
            <label>
              内部名称
              <input ref={nameField} name="character-name" required value={draft().name} onInput={(event) => change({ name: event.currentTarget.value })} />
            </label>
            <label>
              公开显示名
              <input name="character-display-name" required value={draft().displayName} onInput={(event) => change({ displayName: event.currentTarget.value })} />
            </label>
            <label>
              绑定模型
              <select name="character-model" value={modelId()} onChange={(event) => change({ modelId: event.currentTarget.value })}>
                <option value="" selected={!modelId()}>不绑定模型</option>
                <Show when={modelId() && !model()}><option value={modelId()} selected disabled>原模型已下架</option></Show>
                <For each={props.models}>{(item) => {
                  const provider = () => props.providers.find((entry) => entry.key === item.provider);
                  return (
                    <option value={item.id} selected={item.id === modelId()} disabled={!provider() || provider()?.connected === false}>
                      {provider()?.label ?? item.provider} · {item.display_name} · {item.upstream_id}
                    </option>
                  );
                }}</For>
              </select>
            </label>
            <SearchBinding
              api={props.api} initial={initial.searchServiceId} value={draft().searchServiceId}
              onChange={(searchServiceId) => change({ searchServiceId })}
            />
            <label>
              排序（小值优先）
              <input name="character-sort" type="number" step="1" required value={draft().sort} onInput={(event) => change({ sort: event.currentTarget.value })} />
            </label>
            <label class="admin-check">
              <input name="character-enabled" type="checkbox" checked={draft().enabled} onChange={(event) => change({ enabled: event.currentTarget.checked })} />
              启用角色
            </label>
          </div>
          <Show when={!modelId() || !draft().enabled}>
            <p class="admin-note">只有启用并绑定可用模型的角色才会显示在聊天中。</p>
          </Show>
          <Show when={modelId() && issue()}>
            <p class="admin-error" role="alert">{issue()}，请选择可用模型或取消绑定。</p>
          </Show>
          <label>
            系统提示词
            <textarea name="system-prompt" rows="6" value={draft().prompt} onInput={(event) => change({ prompt: event.currentTarget.value })} />
          </label>
          <Show when={conflicts().length}>
            <div class="admin-error" role="alert">
              <p>参数冲突：当前绑定不支持{conflicts().map((item) => item.label).join("、")}。请改选模型或清除冲突项后保存。</p>
              <button type="button" onClick={() => change(clearConflicts(conflicts()))}>清除冲突项</button>
            </div>
          </Show>
          <GenerationOptions draft={draft()} change={change} model={model()} />
          <Appearance
            api={props.api} draft={draft()} change={change} disabled={blocked()} onUploading={setUploading}
            onOpen={(element) => { appearance = element; }}
          />
          <For each={unavailable()}>{(id) => (
            <div class="admin-error" role="alert">
              资源包 {id} 未加载，请移除后保存。{" "}
              <button type="button" onClick={() => change({ packs: packIds().filter((item) => item !== id) })}>移除授权</button>
            </div>
          )}</For>
          <ResourceOptions
            packs={props.packs} draft={draft()} change={change}
            onChooseBackground={(background) => {
              change({ background });
              appearance.open = true;
              appearance.scrollIntoView({ block: "nearest" });
            }}
          />
        </fieldset>
        <Show when={error()}><p class="admin-error" role="alert">{error()}</p></Show>
        <div class="admin-actions">
          <button type="submit" class="primary" disabled={blocked() || cannotSave()}>{busy() ? "保存中…" : "保存角色"}</button>
          <button type="button" disabled={blocked()} onClick={props.onCancel}>取消</button>
        </div>
      </form>
    </section>
  );
}
