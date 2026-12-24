import { batch, createSignal, onCleanup, type Accessor } from "solid-js";
import { emptyModel, errorMessage, type AdminApi, type Provider, type UpstreamModel } from "./api";

export interface DirectorySelection {
  rows: Accessor<UpstreamModel[] | null>;
  selected: Accessor<ReadonlySet<string>>;
  listed: (row: UpstreamModel) => boolean;
  toggle: (row: UpstreamModel, checked: boolean) => void;
  selectAll: (rows: UpstreamModel[]) => void;
  clear: () => void;
}

export function createModelDirectory(options: {
  api: Pick<AdminApi, "saveModel">;
  listed: Accessor<ReadonlySet<string>>;
  onCommitted: (message: string) => Promise<void>;
}) {
  const [rows, setRows] = createSignal<UpstreamModel[] | null>(null);
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  // The parent may keep its previous model list when refreshing a committed batch fails.
  const [confirmed, setConfirmed] = createSignal<ReadonlySet<string>>(new Set());
  const [savedSite, setSavedSite] = createSignal<Provider>();
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [progress, setProgress] = createSignal(0);
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const busy = () => loading() || saving();
  let version = 0;
  let disposed = false;
  onCleanup(() => { disposed = true; version++; });

  const listed = (row: UpstreamModel) => row.listed_model_id !== null
    || confirmed().has(row.upstream_id) || options.listed().has(row.upstream_id);
  const available = (row: UpstreamModel) => row.supported && !listed(row);
  const clear = () => setSelected(new Set<string>());

  function toggle(row: UpstreamModel, checked: boolean) {
    if (busy() || !available(row)) return;
    const next = new Set(selected());
    if (checked) next.add(row.upstream_id);
    else next.delete(row.upstream_id);
    setSelected(next);
  }

  function selectAll(visible: UpstreamModel[]) {
    if (busy()) return;
    const next = new Set(selected());
    for (const row of visible) if (available(row)) next.add(row.upstream_id);
    setSelected(next);
  }

  function reset() {
    version++;
    setLoading(false);
    setRows(null);
    clear();
    setConfirmed(new Set<string>());
    setError("");
    setNotice("");
  }

  async function load(fetchRows: () => Promise<UpstreamModel[]>) {
    if (busy() || disposed) return;
    const request = ++version;
    setLoading(true);
    setError("");
    try {
      const results = await fetchRows();
      if (request !== version) return;
      const keep = new Set<string>();
      for (const row of results) {
        if (selected().has(row.upstream_id) && available(row)) keep.add(row.upstream_id);
      }
      batch(() => { setRows(results); setSelected(keep); });
    } catch (failure) {
      if (request === version) setError(errorMessage(failure));
    } finally {
      if (request === version) setLoading(false);
    }
  }

  function markListed(id: string) {
    const pending = new Set(selected());
    pending.delete(id);
    batch(() => {
      setConfirmed(new Set(confirmed()).add(id));
      setSelected(pending);
    });
  }

  async function submit(target: Provider | (() => Promise<Provider>)) {
    if (busy() || disposed) return false;
    setSaving(true);
    setError("");
    setProgress(0);
    let site = savedSite();
    let wroteSite = false;
    try {
      if (!site && typeof target === "function") {
        try {
          site = await target();
        } catch (failure) {
          if (!disposed) setError(`站点未保存：${errorMessage(failure)}`);
          return false;
        }
        wroteSite = true;
        if (!disposed) setSavedSite(site);
      } else if (typeof target !== "function") {
        site = target;
      }
      if (!site) return false;

      const pending = new Set(selected());
      const known = new Set(confirmed());
      let added = 0;
      let failedId: string | undefined;
      for (const row of rows() ?? []) {
        if (disposed) break;
        const id = row.upstream_id;
        if (!pending.has(id)) continue;
        if (!available(row)) { pending.delete(id); continue; }
        try {
          await options.api.saveModel(null, emptyModel(site.key, id, row.defaults, site));
        } catch (failure) {
          failedId = id;
          if (!disposed) setError(`未能确认「${id}」的上架结果：${errorMessage(failure)}。请检查剩余勾选项。`);
          break;
        }
        known.add(id);
        pending.delete(id);
        added++;
        if (!disposed) setProgress(added);
      }

      const message = [wroteSite && "站点已保存", added && `已上架 ${added} 个模型`].filter(Boolean).join("，");
      if (!disposed) batch(() => {
        setConfirmed(known);
        setSelected(pending);
        if (message) setNotice(message);
      });
      // A lost response or a concurrent import can mean even the first failed POST is listed.
      if (message || failedId) await options.onCommitted(message);
      if (!disposed && failedId && options.listed().has(failedId)) {
        const listedIds = options.listed();
        batch(() => {
          setSelected(new Set([...pending].filter((id) => !listedIds.has(id))));
          setError("");
          setNotice(`已核实「${failedId}」在模型库中。${selected().size ? "可继续上架剩余模型。" : ""}`);
        });
      }
      return !disposed && !failedId;
    } finally {
      if (!disposed) setSaving(false);
    }
  }

  return {
    rows, selected, listed, toggle, selectAll, clear, load, reset, markListed, submit,
    loading, saving, busy, progress, error, notice, savedSite,
  };
}
