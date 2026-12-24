import { createMemo, createSignal, For, Show } from "solid-js";
import type { UpstreamModel } from "./api";
import type { DirectorySelection } from "./modelDirectory";

export function DirectoryList(props: {
  selection: DirectorySelection;
  disabled: boolean;
  configure?: (item: UpstreamModel) => void;
}) {
  const directory = props.selection;
  const [query, setQuery] = createSignal("");
  const [filter, setFilter] = createSignal("all");
  const visible = createMemo(() => {
    const search = query().trim().toLocaleLowerCase();
    const mode = filter();
    const rows = directory.rows() ?? [];
    if (!search && mode === "all") return rows;
    return rows.filter((row) => {
      if (mode === "available" && (!row.supported || directory.listed(row))) return false;
      if (mode === "selected" && !directory.selected().has(row.upstream_id)) return false;
      if (mode === "listed" && !directory.listed(row)) return false;
      return !search || row.upstream_id.toLocaleLowerCase().includes(search)
        || row.defaults?.display_name.toLocaleLowerCase().includes(search);
    });
  });
  return (
    <Show when={directory.rows()?.length} fallback={<p class="admin-empty">目录为空，可在「模型」中手动上架。</p>}>
      <fieldset disabled={props.disabled}>
        <div class="admin-toolbar">
          <label class="admin-grow">搜索名称或模型 ID
            <input
              name={props.configure ? "directory-search" : "provider-model-search"}
              type="search" value={query()} onInput={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
          <label>上架状态
            <select value={filter()} onChange={(event) => setFilter(event.currentTarget.value)}>
              <option value="all">全部模型</option>
              <option value="available">可上架</option>
              <option value="selected">已勾选</option>
              <option value="listed">已上架</option>
            </select>
          </label>
        </div>
        <div class="admin-actions">
          <button type="button" disabled={!visible().length} onClick={() => directory.selectAll(visible())}>全选搜索结果</button>
          <button type="button" disabled={!directory.selected().size} onClick={directory.clear}>取消全选</button>
          <span class="admin-note" role="status">显示 {visible().length} 个 · 共选 {directory.selected().size} 个</span>
        </div>
        <div class="admin-directory" role="group" aria-label="模型目录">
          <For each={visible()} fallback={<p class="admin-empty">没有符合条件的模型。</p>}>
            {(row) => {
              const listed = createMemo(() => directory.listed(row));
              return (
                <div class="admin-directory-row">
                  <label class="admin-check">
                    <input
                      type="checkbox" aria-label={`选择上架 ${row.upstream_id}`}
                      disabled={!row.supported || listed()}
                      checked={listed() || directory.selected().has(row.upstream_id)}
                      onChange={(event) => directory.toggle(row, event.currentTarget.checked)}
                    />
                    <span>
                      <span class="mono">{row.upstream_id}</span>
                      <Show when={row.defaults?.display_name && row.defaults.display_name !== row.upstream_id}>
                        <br /><small>{row.defaults?.display_name}</small>
                      </Show>
                    </span>
                  </label>
                  <small>
                    {listed() ? "已上架" : !row.supported ? "暂不支持此协议"
                      : `上下文 ${row.defaults?.context_window?.toLocaleString() ?? "未知"}${row.price_source ? " · 含价格" : ""}`}
                  </small>
                  <Show when={props.configure && row.supported && !listed()}>
                    <button type="button" onClick={() => props.configure?.(row)}>配置后上架</button>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </fieldset>
    </Show>
  );
}
