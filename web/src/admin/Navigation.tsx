import { createSignal, For, onCleanup, Show } from "solid-js";
import { allThemes, applyTheme, themeId } from "../themes";
import type { CatalogPage } from "./catalog";

const pages = {
  monitor:   { name: "用量监控", icon: "M3 3v17h18M7 15l4-5 4 2 6-8" },
  accounts:  { name: "账号连接", icon: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19" },
  providers: { name: "API 站点", icon: "M4 3h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM4 14h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1ZM7 6.5h.1M7 17.5h.1" },
  models:    { name: "模型库", icon: "M12 2 2.5 7 12 12l9.5-5L12 2Zm-9.5 10 9.5 5 9.5-5m-19 5 9.5 5 9.5-5" },
  roles:     { name: "角色管理", icon: "M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-7l-6 3v-3a3 3 0 0 1-2-3ZM8 9v1m8-1v1m-7 3q3 3 6 0" },
  search:    { name: "搜索服务", icon: "M18 10.5A7.5 7.5 0 1 1 3 10.5a7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5" },
  resources: { name: "资源包", icon: "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM3 17l5-5 4 4 4-5 5 5M15 8h.1" },
  users:     { name: "用户管理", icon: "M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12.5 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM16 3a4 4 0 0 1 0 8m2 4q4 1 4 6" },
};
export type Page = keyof typeof pages;
const sections = [
  { title: "概览", items: ["monitor"] },
  { title: "模型与服务", items: ["accounts", "providers", "models", "search"] },
  { title: "工作区", items: ["roles", "resources", "users"] },
] as const;

export function catalogPage(page: Page): CatalogPage | undefined {
  if (page === "providers" || page === "models" || page === "roles" || page === "resources") return page;
}

export function activePage(fragment = location.hash): Page {
  const hash = fragment.slice(1);
  return Object.hasOwn(pages, hash) ? hash as Page : "monitor";
}

export function pageTitle(page: Page) { return pages[page].name; }

function Icon(props: { path: string }) {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
    <path d={props.path} />
  </svg>;
}

export function Brand() {
  return <div class="admin-brand">
    <svg aria-hidden="true" width="31" height="31" viewBox="0 0 32 32" fill="none">
      <path d="M4 14 5 4l8 5a18 18 0 0 1 6 0l8-5 1 10c5 11-5 15-12 15S-1 25 4 14Z" fill="var(--nk-accent)" />
      <path d="M10 17v2m12-2v2m-9 2q1.5 2.5 3 0 1.5 2.5 3 0" stroke="var(--nk-on-accent)" stroke-width="2" stroke-linecap="round" />
    </svg>
    <span>nekochat</span><small>管理</small>
  </div>;
}

export function ThemeSelect() {
  return <label class="admin-theme">
    <Icon path="M12 2a10 10 0 1 0 0 20h1a2 2 0 0 0 1-4c-2-1-1-4 1-4h3q4 0 4-4 0-7-10-8ZM7 10h.1M11 7h.1M16 8h.1M6 15h.1" />
    <select aria-label="主题" value={themeId()} onChange={(event) => {
      const theme = allThemes().find((item) => item.id === event.currentTarget.value);
      if (theme) applyTheme(theme);
    }}>
      <For each={allThemes()}>{(theme) => <option value={theme.id} selected={theme.id === themeId()}>{theme.group} · {theme.name}</option>}</For>
    </select>
  </label>;
}

export function Navigation(props: { page: Page }) {
  const media = window.matchMedia("(max-width: 800px)");
  const [compact, setCompact] = createSignal(media.matches);
  const resized = () => setCompact(media.matches);
  media.addEventListener("change", resized);
  onCleanup(() => media.removeEventListener("change", resized));
  let dialog!: HTMLDialogElement;
  const menu = () => <div class="admin-menu">
    <div class="admin-menu-header">
      <Brand />
      <Show when={compact()}>
        <button type="button" class="admin-menu-button" aria-label="关闭导航" onClick={() => dialog.close()}><Icon path="M6 6l12 12M6 18 18 6" /></button>
      </Show>
    </div>
    <nav aria-label="管理功能">
      <For each={sections}>{(section) => <div class="admin-nav-section">
        <div class="admin-nav-label">{section.title}</div>
        <For each={section.items}>{(key) => <a href={`#${key}`} aria-current={props.page === key ? "page" : undefined}
          onClick={() => { if (compact()) dialog.close(); }}>
          <Icon path={pages[key].icon} />{pages[key].name}
        </a>}</For>
      </div>}</For>
    </nav>
    <footer>
      <ThemeSelect />
      <a href="/"><Icon path="M20 12H4m7-7-7 7 7 7" />返回聊天</a>
    </footer>
  </div>;
  return <Show when={compact()} fallback={<aside class="admin-rail">{menu()}</aside>}>
    <header class="admin-mobile-bar">
      <button type="button" class="admin-menu-button" aria-label="打开导航" aria-haspopup="dialog" onClick={() => dialog.showModal()}><Icon path="M3 6h18M3 12h18M3 18h18" /></button>
      <Brand />
    </header>
    <dialog ref={dialog} aria-label="管理导航" class="admin-drawer" onClick={(event) => {
      if (event.target === dialog) dialog.close();
    }}>{menu()}</dialog>
  </Show>;
}
