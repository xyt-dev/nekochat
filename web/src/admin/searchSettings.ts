import { createSignal, onCleanup, type Accessor } from "solid-js";
import { AdminError, type AdminApi, type SearchConnectionWrite, type SearchResponse, type SearchService, type SearchServiceWrite } from "./api";
import { createConnectionDraft, type ConnectionDraft } from "./searchDrafts";
import { createSearchUsage } from "./searchUsage";

type Activity = "reload" | "saveConnection" | "check" | "refresh" | "saveService" | "delete" | "search";

export interface SearchConnectionState {
  connection: Accessor<ConnectionDraft | undefined>;
  connectionError: Accessor<string>;
  connectionNotice: Accessor<string>;
  activity: Accessor<Activity | undefined>;
  locked: Accessor<boolean>;
  reload(): Promise<void>;
  saveConnection(): Promise<void>;
  checkConnection(): Promise<void>;
}

export interface SearchTestState {
  query: Accessor<string>;
  consent: Accessor<boolean>;
  pending: Accessor<boolean>;
  disabled: Accessor<boolean>;
  error: Accessor<string>;
  result: Accessor<SearchResponse | undefined>;
  setQuery(text: string): void;
  setConsent(confirmed: boolean): void;
  submit(): Promise<void>;
}

export function createSearchSettings(api: AdminApi) {
  const [connection, setConnection] = createSignal<ConnectionDraft>();
  const [connectionError, setConnectionError] = createSignal("");
  const [connectionNotice, setConnectionNotice] = createSignal("");
  const [services, setServices] = createSignal<SearchService[]>([]);
  const [catalogError, setCatalogError] = createSignal("");
  const [catalogNotice, setCatalogNotice] = createSignal("");
  const [deleteError, setDeleteError] = createSignal("");
  const [editor, setEditor] = createSignal<{ initial: SearchService | null }>();
  const [activity, setActivity] = createSignal<Activity>();
  const usage = createSearchUsage(api);
  const controller = new AbortController();
  const { signal } = controller;
  onCleanup(() => {
    controller.abort();
    connection()?.reset();
  });

  // Keep the lock above the service cards: a directory refresh can replace every card.
  const locked = () => signal.aborted || !!activity() || !!editor();
  const catalogDisabled = () => locked() || !!catalogError() || !connection()?.saved.enabled;
  async function run(action: Activity, task: () => Promise<void>) {
    if (signal.aborted || activity()) return;
    setActivity(action);
    try { await task(); }
    finally { setActivity(undefined); }
  }

  async function readServices(committed = false) {
    setActivity("refresh");
    setCatalogError("");
    setDeleteError("");
    try {
      const values = await api.searchServices(signal);
      if (!signal.aborted) setServices(values);
    } catch {
      if (signal.aborted) return;
      setCatalogError(committed
        ? "目录刷新失败。更改已生效，无需再次提交，请刷新目录。"
        : "无法读取服务目录，请检查引擎地址和管理令牌后刷新。");
    }
  }
  async function refresh() {
    if (locked() || !connection()?.saved.enabled) return;
    setCatalogNotice("");
    await run("refresh", readServices);
  }

  function clearCatalog() {
    setServices([]);
    setCatalogError("");
    setDeleteError("");
    setCatalogNotice("");
  }
  async function reload() {
    if (locked()) return;
    await run("reload", async () => {
      connection()?.reset();
      setConnection(undefined);
      setConnectionNotice("");
      setConnectionError("");
      clearCatalog();
      try {
        const saved = await api.searchConnection(signal);
        if (signal.aborted) return;
        setConnection(createConnectionDraft(saved));
        if (saved.enabled) await readServices();
      } catch {
        if (!signal.aborted) setConnectionError("无法读取搜索连接，请重新读取。");
      }
    });
  }
  async function saveConnection() {
    const form = connection();
    if (locked() || !form?.dirty()) return;
    setConnectionNotice("");
    setConnectionError("");
    let body: SearchConnectionWrite;
    try { body = form.payload(); }
    catch (failure) {
      setConnectionError((failure as Error).message);
      return;
    }
    await run("saveConnection", async () => {
      let saved;
      try { saved = await api.saveSearchConnection(body, signal); }
      catch {
        if (!signal.aborted) setConnectionError("未能确认保存，请检查引擎地址和两种令牌。");
        return;
      }
      if (signal.aborted) return;
      form.reset();
      clearCatalog();
      setConnection(createConnectionDraft(saved));
      setConnectionNotice("搜索连接已保存。");
      if (saved.enabled) await readServices(true);
    });
  }
  async function checkConnection() {
    if (locked() || !connection()?.saved.enabled) return;
    await run("check", async () => {
      setConnectionNotice("");
      setConnectionError("");
      try {
        const result = await api.testSearchConnection(signal);
        if (signal.aborted) return;
        if (result.ok) setConnectionNotice(`已验证运行和管理授权，共 ${result.services} 个服务。未发起搜索。`);
        else setConnectionError("连接验证未通过。");
      } catch {
        if (!signal.aborted) setConnectionError("连接验证失败，请检查已保存的地址和令牌。");
      }
    });
  }

  function edit(initial: SearchService | null) {
    if (catalogDisabled()) return;
    setCatalogNotice("");
    setDeleteError("");
    setEditor({ initial });
  }
  async function saveService(body: SearchServiceWrite) {
    const draft = editor();
    if (!draft) return;
    await run("saveService", async () => {
      const saved = await api.saveSearchService(draft.initial?.id ?? null, body, signal);
      if (signal.aborted) return;
      setEditor(undefined);
      setServices((items) => draft.initial
        ? items.map((item) => item.id === saved.id ? saved : item)
        : [...items, saved]);
      setCatalogNotice("搜索服务已保存。");
      await readServices(true);
    });
  }
  async function remove(service: SearchService) {
    if (catalogDisabled()) return;
    await run("delete", async () => {
      setCatalogNotice("");
      setDeleteError("");
      try { await api.deleteSearchService(service.id, signal); }
      catch (failure) {
        if (!signal.aborted) setDeleteError(failure instanceof AdminError && failure.status === 409
          ? "服务仍被角色使用，请先解除绑定。" : "未能确认删除，请刷新目录核对。");
        return;
      }
      if (signal.aborted) return;
      setServices((items) => items.filter((item) => item.id !== service.id));
      setCatalogNotice("搜索服务已删除。");
      await readServices(true);
    });
  }

  function createTest(service: SearchService): SearchTestState {
    const [query, setQuery] = createSignal("");
    const [consent, setConsent] = createSignal(false);
    const [pending, setPending] = createSignal(false);
    const [error, setError] = createSignal("");
    const [result, setResult] = createSignal<SearchResponse>();
    const disabled = () => catalogDisabled() || usage.loading() || !service.enabled || !service.connected;
    async function submit() {
      // Consent belongs to the displayed configuration, not just a reusable service ID.
      if (!consent() || disabled() || !services().includes(service)) return;
      const text = query().trim();
      if (!text || text.length > 256 || (text.length > 128 && Array.from(text).length > 128)) {
        setError("搜索问题须为 1–128 个字符。");
        return;
      }
      await run("search", async () => {
        setPending(true);
        setConsent(false);
        setError("");
        setResult(undefined);
        try {
          const response = await api.testSearchService(service.id, text, signal);
          if (!signal.aborted) setResult(response);
        } catch {
          if (!signal.aborted) setError("真实搜索失败，仍可能产生费用或消耗额度。请先核对用量。");
        } finally {
          if (!signal.aborted) await usage.load();
          setPending(false);
        }
      });
    }
    return {
      query, consent, pending, disabled, error, result, submit,
      setQuery(text) {
        setQuery(text);
        setConsent(false);
        setError("");
      },
      setConsent(confirmed) { setConsent(confirmed && !disabled()); },
    };
  }

  return {
    connection, connectionNotice, connectionError, reload, saveConnection, checkConnection,
    services, catalogError, catalogNotice, deleteError, refresh, catalogDisabled, remove,
    editor, edit, saveService, cancel: () => setEditor(undefined), activity, locked, usage, createTest,
  };
}
