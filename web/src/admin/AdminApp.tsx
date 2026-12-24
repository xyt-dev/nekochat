import { createEffect, createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { render } from "solid-js/web";
import "./admin.css";
import { loadCustomThemes } from "../themes";
import { createAdminApi, errorMessage, type AdminApi } from "./api";
import { createCatalog, type CatalogPage } from "./catalog";
import { activePage, Brand, catalogPage, Navigation, pageTitle, ThemeSelect, type Page } from "./Navigation";
import { ChatgptConnection } from "./ChatgptConnection";
import { Models, Providers } from "./Management";
import { Roles } from "./Roles";
import { Monitor } from "./Monitor";
import { ResourcePacks } from "./ResourcePacks";
import { Users } from "./Users";
import { SearchServices } from "./SearchServices";

function CatalogView(props: { page: CatalogPage; api: AdminApi }) {
  const catalog = createCatalog(props.api, props.page);
  onMount(catalog.reload);
  return <>
    <Show when={catalog.error()}>
      <div class="admin-error admin-actions" role="alert">
        <span>{catalog.error()}</span>
        <button type="button" disabled={catalog.loading()} onClick={catalog.reload}>重新读取</button>
      </div>
    </Show>
    <Show when={catalog.data()} fallback={<Show when={catalog.loading()}><p role="status">读取配置中…</p></Show>}>
      {(data) => {
        const view = { api: props.api, onCommitted: catalog.onCommitted };
        return <div inert={!!catalog.error()}>
          <Switch>
            <Match when={props.page === "providers"}><Providers {...view} {...data()} /></Match>
            <Match when={props.page === "models"}><Models {...view} {...data()} /></Match>
            <Match when={props.page === "roles"}><Roles {...view} {...data()} /></Match>
            <Match when={props.page === "resources"}><ResourcePacks packs={data().packs} /></Match>
          </Switch>
        </div>;
      }}
    </Show>
  </>;
}

function Dashboard(props: { api: AdminApi }) {
  const [page, setPage] = createSignal(activePage());
  const [warning, setWarning] = createSignal("");
  let main!: HTMLElement;
  let heading!: HTMLHeadingElement;
  const saving = () => main.querySelector('.admin-editor[aria-busy="true"], .admin-editor [aria-busy="true"], [data-saving="true"]');
  const dirty = () => main.querySelector('[data-dirty="true"]');

  let position: number = history.state?.adminPosition ?? 0;
  function canLeave() {
    if (saving()) {
      setWarning("正在提交更改，请完成后再切换页面。");
      return false;
    }
    return !dirty() || window.confirm("有未保存的更改，确定放弃并离开吗？");
  }
  function show(next: Page) {
    setWarning("");
    setPage(next);
    window.scrollTo(0, 0);
    heading.focus({ preventScroll: true });
  }
  function followLink(event: MouseEvent) {
    if (event.defaultPrevented || event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link || link.target) return;
    event.preventDefault();
    const next = activePage(link.hash);
    if (next === page() || !canLeave()) return;
    history.pushState({ adminPosition: ++position }, "", link.hash);
    show(next);
  }
  function traverse() {
    const next = activePage();
    const destination = history.state?.adminPosition ?? position + 1;
    if (next !== page() && !canLeave()) {
      // Undo the traversal, not the destination entry. Back must still work after a refusal.
      history.go(position - destination);
      return;
    }
    position = destination;
    if (history.state?.adminPosition == null) history.replaceState({ adminPosition: position }, "");
    if (next !== page()) show(next);
  }
  function beforeUnload(event: BeforeUnloadEvent) {
    if (saving() || dirty()) event.preventDefault();
  }
  createEffect(() => { document.title = `${pageTitle(page())} · nekochat 管理`; });
  onMount(() => {
    history.replaceState({ ...history.state, adminPosition: position }, "");
    window.addEventListener("popstate", traverse);
    window.addEventListener("beforeunload", beforeUnload);
    onCleanup(() => {
      window.removeEventListener("popstate", traverse);
      window.removeEventListener("beforeunload", beforeUnload);
    });
  });
  return <div class="admin-shell" onClick={followLink}>
    <Navigation page={page()} />
    <main class="admin-main" ref={main}>
      <h1 ref={heading} tabindex="-1">{pageTitle(page())}</h1>
      <Show when={warning()}>
        <div role="status" class="admin-notice admin-actions">
          {warning()}<button type="button" onClick={() => setWarning("")}>知道了</button>
        </div>
      </Show>
      <Switch>
        <Match when={page() === "monitor"}><Monitor api={props.api} /></Match>
        <Match when={page() === "accounts"}><ChatgptConnection api={props.api} /></Match>
        <Match when={page() === "users"}><Users api={props.api} /></Match>
        <Match when={page() === "search"}><SearchServices api={props.api} /></Match>
        <Match when={catalogPage(page())} keyed>{(key) => <CatalogView api={props.api} page={key} />}</Match>
      </Switch>
    </main>
  </div>;
}

type Session = "checking" | "login" | "disabled" | "ready" | "error";

function AdminApp() {
  const [session, setSession] = createSignal<Session>("checking");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  let password!: HTMLInputElement;
  // Requests from a previous dashboard must not close a newer admin session.
  function sessionApi() {
    const instance = createAdminApi((status) => {
      if (instance !== api) return;
      setError("");
      setSession(status === 404 ? "disabled" : "login");
    });
    return instance;
  }
  let api: AdminApi = sessionApi();

  async function checkSession() {
    setSession("checking");
    setError("");
    try {
      await api.providers();
      setSession("ready");
    } catch (failure) {
      if (session() !== "checking") return;
      setError(errorMessage(failure));
      setSession("error");
    }
  }
  async function login(event: SubmitEvent) {
    event.preventDefault();
    if (busy()) return;
    setBusy(true);
    setError("");
    api = sessionApi();
    const submitted = password.value;
    password.value = "";
    try {
      await api.session(submitted);
      setSession("ready");
    } catch (failure) {
      if (session() === "login") setError(errorMessage(failure));
    } finally {
      setBusy(false);
      if (session() === "login") password.focus();
    }
  }
  createEffect(() => { if (session() !== "ready") document.title = "nekochat · 管理"; });
  onMount(() => {
    void checkSession();
    // Fetch independently of the ordinary chat access-password queue.
    void loadCustomThemes(async () => {
      const response = await fetch("/api/themes", { credentials: "same-origin" });
      if (!response.ok) throw new Error("主题列表不可用");
      return response.json();
    });
  });
  return <div class="admin-app">
    <Show when={session() === "ready"} fallback={
      <div class="admin-entrance">
        <header><a href="/">返回聊天</a><ThemeSelect /></header>
        <main class="admin-gate">
          <Brand />
          <Switch>
            <Match when={session() === "checking"}><p role="status">正在检查管理会话…</p></Match>
            <Match when={session() === "login"}>
              <h1>登录管理中心</h1>
              <p class="admin-note">使用独立管理密码，不是聊天账号密码。</p>
              <form onSubmit={login}>
                <label>管理密码
                  <input ref={password} name="admin-password" type="password" autocomplete="current-password" required autofocus disabled={busy()} />
                </label>
                <Show when={error()}><p class="admin-error" role="alert">{error()}</p></Show>
                <button type="submit" class="primary" disabled={busy()}>{busy() ? "登录中…" : "登录"}</button>
              </form>
            </Match>
            <Match when={session() === "disabled" || session() === "error"}>
              <h1>{session() === "disabled" ? "管理端未启用" : "无法连接管理端"}</h1>
              <p role="alert" class="admin-note">{error() || "请在服务器配置中设置独立的 admin_password，然后重启服务。"}</p>
              <button type="button" onClick={checkSession}>重新检查</button>
            </Match>
          </Switch>
        </main>
      </div>
    }><Dashboard api={api} /></Show>
  </div>;
}

export function mountAdmin(root: HTMLElement) {
  render(() => <AdminApp />, root);
}
