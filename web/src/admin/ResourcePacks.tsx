import { batch, createMemo, createSignal, For, Show } from "solid-js";
import { localImageUrl } from "../localImages";
import type { ResourcePack } from "./api";
import { assetPage, matchingAssets } from "./resourcePreview";
import "./resources.css";

interface PreviewProps {
  pack: ResourcePack;
  onChooseBackground?: (url: string) => void;
}

/** Mount the filter and the current page of images only while the preview is open. */
export function PackPreview(props: PreviewProps) {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [page, setPage] = createSignal(0);
  return (
    <details class="admin-pack-preview resource-preview" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>预览素材 · {props.pack.sticker_count.toLocaleString()} 张</summary>
      <Show when={open() && props.pack}>
        {(pack) => {
          const matches = createMemo(() => matchingAssets(pack().assets, query()));
          const visible = createMemo(() => assetPage(matches(), page()));
          return (
            <div class="resource-gallery">
              <div class="resource-controls">
                <label>
                  搜索素材
                  <input type="search" aria-label={`搜索 ${props.pack.name} 素材`} value={query()}
                    onInput={(event) => batch(() => {
                      setQuery(event.currentTarget.value);
                      setPage(0);
                    })}
                    onKeyDown={(event) => {
                      // This preview is also embedded inside the character editor form.
                      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
                    }} />
                </label>
                <div class="admin-actions resource-pages">
                  <Show when={visible().count > 1}>
                    <button type="button" disabled={visible().index === 0} onClick={() => setPage(visible().index - 1)}>上一页</button>
                  </Show>
                  <span role="status" class="admin-note">
                    {matches().length.toLocaleString()} 张
                    <Show when={visible().count > 1}> · {visible().index + 1} / {visible().count} 页</Show>
                  </span>
                  <Show when={visible().count > 1}>
                    <button type="button" disabled={visible().index + 1 === visible().count} onClick={() => setPage(visible().index + 1)}>下一页</button>
                  </Show>
                </div>
              </div>
              <div class="admin-asset-grid">
                <For each={visible().items} fallback={<p class="admin-note">没有匹配的素材。</p>}>
                  {(asset) => (
                    <figure>
                      <Show when={localImageUrl(asset.url)} fallback={<p class="admin-error">非本站素材，无法预览。</p>}>
                        {(url) => <>
                          <img src={url()} alt={asset.name} loading="lazy" decoding="async" width="120" height="120" />
                          <Show when={props.onChooseBackground}>
                            <button type="button" aria-label={`将 ${asset.name} 用作背景`}
                              onClick={() => props.onChooseBackground?.(url())}>用作背景</button>
                          </Show>
                        </>}
                      </Show>
                      <figcaption>{asset.name}</figcaption>
                    </figure>
                  )}
                </For>
              </div>
            </div>
          );
        }}
      </Show>
    </details>
  );
}

function PackText(props: { title: string; text: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{props.title}</summary>
      <Show when={open()}><pre class="admin-resource-text" tabIndex={0}>{props.text}</pre></Show>
    </details>
  );
}

export function ResourcePacks(props: { packs: ResourcePack[] }) {
  const [query, setQuery] = createSignal("");
  const matches = createMemo(() => {
    const term = query().trim().toLocaleLowerCase();
    if (!term) return props.packs;
    return props.packs.filter((pack) => pack.name.toLocaleLowerCase().includes(term)
      || pack.id.toLocaleLowerCase().includes(term) || pack.description.toLocaleLowerCase().includes(term));
  });
  const count = createMemo(() => props.packs.reduce((total, pack) => total + pack.sticker_count, 0));

  return (
    <section class="resource-library" aria-labelledby="resource-packs-title">
      <div class="admin-section-heading">
        <div>
          <h2 id="resource-packs-title">本地资源</h2>
          <p class="admin-note">{props.packs.length} 个包 · {count().toLocaleString()} 张素材。聊天只使用已授权给角色的包。</p>
        </div>
        <label>
          搜索名称、标识或简介
          <input type="search" name="resource-pack-search" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
      </div>
      <Show when={query().trim()}><p class="admin-note" role="status">匹配 {matches().length} 个包</p></Show>
      <div class="admin-card-list">
        <For each={matches()} fallback={
          <p class="admin-empty">{props.packs.length ? "没有匹配的资源包。" : "尚未加载本地资源包。"}</p>
        }>
          {(pack) => (
            <article class="admin-card resource-pack" data-pack-id={pack.id}>
              <div class="resource-pack-title">
                <h3>{pack.name}</h3>
                <span class="admin-badge">{pack.sticker_count ? `${pack.sticker_count.toLocaleString()} 张` : "指令包"}</span>
              </div>
              <p class="admin-note mono">{pack.id}</p>
              <Show when={pack.description}><p>{pack.description}</p></Show>
              <Show when={pack.sticker_count > 0}><PackPreview pack={pack} /></Show>
              <Show when={pack.attribution}><PackText title="来源与署名" text={pack.attribution} /></Show>
              <Show when={pack.skill}><PackText title="SKILL 指引（只读）" text={pack.skill} /></Show>
            </article>
          )}
        </For>
      </div>
      <details>
        <summary>如何添加资源包？</summary>
        <p class="admin-note">内置资源随程序提供。将额外的包目录放入服务器的 <code>data_dir/skills</code>，重启后加载。本站不下载网络素材，也不执行包内脚本。</p>
      </details>
    </section>
  );
}
