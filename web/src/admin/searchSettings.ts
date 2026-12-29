import { createSignal, onCleanup, type Accessor } from "solid-js";
import { AdminError, type AdminApi, type ListedModel, type Provider, type SearchConnectionWrite, type SearchGroup,
  type SearchGroupResponse, type SearchGroupSpec, type SearchResponse, type SearchService, type SearchServiceWrite } from "./api";
import { createConnectionDraft, type ConnectionDraft } from "./searchDrafts";
import { createSearchUsage } from "./searchUsage";

type Activity = "reload" | "saveConnection" | "check" | "refresh" | "saveService" | "saveGroup" | "delete" | "search";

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
  result: Accessor<SearchResponse | SearchGroupResponse | undefined>;
  setQuery(text: string): void;
  setConsent(confirmed: boolean): void;
  submit(): Promise<void>;
}

export function createSearchSettings(api: AdminApi) {
  const [connection, setConnection] = createSignal<ConnectionDraft>();
  const [connectionError, setConnectionError] = createSignal("");
  const [connectionNotice, setConnectionNotice] = createSignal("");
  const [services, setServices] = createSignal<SearchService[]>([]);
  const [groups, setGroups] = createSignal<SearchGroup[]>([]);
  const [models, setModels] = createSignal<ListedModel[]>([]);
  const [providers, setProviders] = createSignal<Provider[]>([]);
  const [groupError, setGroupError] = createSignal("");
  const [modelError, setModelError] = createSignal("");
  const [groupEditor, setGroupEditor] = createSignal<{ initial: SearchGroup | null; copy: boolean }>();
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
  const locked = () => signal.aborted || !!activity() || !!editor() || !!groupEditor();
  const catalogDisabled = () => locked() || !!catalogError() || !connection()?.saved.enabled;
  const groupsDisabled = () => catalogDisabled() || !!groupError();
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
    setGroupError("");
    setModelError("");
    // A failed group or model read must not prevent repairing engine credentials.
    const [engines, combos, library] = await Promise.allSettled([
      api.searchServices(signal), api.searchGroups(signal), Promise.all([api.models(), api.providers()]),
    ]);
    if (signal.aborted) return;
    const notice = committed ? "更改已生效，无需再次提交。" : "";
    if (engines.status === "fulfilled") setServices(engines.value);
    else setCatalogError(`${notice}无法读取搜索引擎，请检查连接设置后刷新目录。`);
    if (combos.status === "fulfilled") setGroups(combos.value);
    else setGroupError(`${notice}无法读取搜索组合，请刷新目录。`);
    if (library.status === "fulfilled") {
      setModels(library.value[0]);
      setProviders(library.value[1]);
    } else {
      setModels([]);
      setProviders([]);
      setModelError("模型库暂不可用。请刷新目录后再配置辅助模型。");
    }
  }
  async function refresh() {
    if (locked() || !connection()?.saved.enabled) return;
    setCatalogNotice("");
    await run("refresh", readServices);
  }

  function clearCatalog() {
    setServices([]);
    setGroups([]);
    setGroupError("");
    setModelError("");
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
        if (result.ok) setConnectionNotice(`已验证运行和管理授权，共 ${result.services} 个搜索引擎。未发起搜索。`);
        else setConnectionError("连接验证未通过。");
      } catch {
        if (!signal.aborted) setConnectionError("连接验证失败，请检查已保存的地址和令牌。");
      }
    });
  }

  function edit(initial: SearchService | null) {
    if (catalogDisabled() || (initial && !services().includes(initial))) return;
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
      setCatalogNotice("搜索引擎已保存。");
      await readServices(true);
    });
  }
  async function remove(service: SearchService) {
    if (catalogDisabled() || !services().includes(service)) return;
    await run("delete", async () => {
      setCatalogNotice("");
      setDeleteError("");
      try { await api.deleteSearchService(service.id, signal); }
      catch (failure) {
        if (!signal.aborted) setDeleteError(failure instanceof AdminError && failure.status === 409
          ? "引擎仍被角色或组合使用，请先解除绑定。" : "未能确认删除，请刷新目录核对。");
        return;
      }
      if (signal.aborted) return;
      setServices((items) => items.filter((item) => item.id !== service.id));
      setCatalogNotice("搜索引擎已删除。");
      await readServices(true);
    });
  }

  function editGroup(initial: SearchGroup | null, copy = false) {
    if (groupsDisabled() || (initial && (!groups().includes(initial) || (initial.implicit && !copy)))) return;
    setCatalogNotice("");
    setDeleteError("");
    setGroupEditor({ initial, copy });
  }
  async function saveGroup(body: SearchGroupSpec) {
    const draft = groupEditor();
    if (!draft) return;
    await run("saveGroup", async () => {
      const id = draft.copy ? null : draft.initial?.id ?? null;
      const saved = await api.saveSearchGroup(id, body, signal);
      if (signal.aborted) return;
      setGroupEditor(undefined);
      setGroups((items) => id ? items.map((item) => item.id === id ? saved : item) : [...items, saved]);
      setCatalogNotice(id ? "搜索组合已更新，已绑定的角色下一轮生效。" : "搜索组合已创建，请到角色管理中绑定。");
      await readServices(true);
    });
  }
  async function removeGroup(group: SearchGroup) {
    if (groupsDisabled() || group.implicit || group.bound_roles || !groups().includes(group)) return;
    await run("delete", async () => {
      setCatalogNotice("");
      setDeleteError("");
      try { await api.deleteSearchGroup(group.id, signal); }
      catch (failure) {
        if (!signal.aborted) setDeleteError(failure instanceof AdminError && failure.status === 409
          ? "组合已被角色使用，请先解除绑定。" : "未能确认删除，请刷新目录核对。");
        return;
      }
      if (signal.aborted) return;
      setGroups((items) => items.filter((item) => item.id !== group.id));
      setCatalogNotice("搜索组合已删除。");
      await readServices(true);
    });
  }

  function createTest(service: SearchService | SearchGroup): SearchTestState {
    const [query, setQuery] = createSignal("");
    const [consent, setConsent] = createSignal(false);
    const [pending, setPending] = createSignal(false);
    const [error, setError] = createSignal("");
    const [result, setResult] = createSignal<SearchResponse | SearchGroupResponse>();
    const isGroup = "engines" in service;
    const disabled = () => catalogDisabled() || usage.loading() || !service.enabled || !service.connected
      || (isGroup ? !!groupError() || (!!service.helper && !!modelError()) || !groups().includes(service)
        : !services().includes(service));
    async function submit() {
      // Consent belongs to the displayed configuration, not just a reusable service ID.
      if (!consent() || disabled()) return;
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
          const response = isGroup ? await api.testSearchGroup(service.id, text, signal)
            : await api.testSearchService(service.id, text, signal);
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
        setResult(undefined);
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
    groups, models, providers, groupError, modelError, groupsDisabled, groupEditor, editGroup, saveGroup, removeGroup,
    cancelGroup: () => setGroupEditor(undefined),
    editor, edit, saveService, cancel: () => setEditor(undefined), activity, locked, usage, createTest,
  };
}
