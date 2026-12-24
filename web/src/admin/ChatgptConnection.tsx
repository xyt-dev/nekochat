import { createEffect, createMemo, For, onCleanup, onMount, Show } from "solid-js";
import type { AdminApi } from "./api";
import { accountRows, createChatgptConnection, type ChatgptFlow } from "./chatgptAuth";
import "./chatgpt-auth.css";

const usageUrl = "https://chatgpt.com/settings/usage";
const accountState = {
  active: "正在使用",
  identity: "当前账号 · 仅登录",
  saved: "已保存会话",
  reauthorize: "需重新授权",
};

function Authorization(props: { flow: ChatgptFlow }) {
  const flow = props.flow;
  return (
    <form
      class="admin-editor chatgpt-auth-flow"
      data-dirty={!!flow.redirect() || !!flow.attempt()?.href}
      aria-busy={!!flow.busy()}
      autocomplete="off"
      onSubmit={(event) => { event.preventDefault(); void flow.finish(); }}
    >
      <Show when={flow.attempt()} keyed fallback={
        <div class="chatgpt-auth-start">
          <button
            type="button" classList={{ primary: !flow.status()?.accounts.length }} disabled={!flow.status() || !!flow.busy()}
            onClick={() => void flow.begin()}
          >
            {flow.busy() === "start" ? "正在准备授权…" : "添加 ChatGPT 账号"}
          </button>
          <span class="admin-note">{flow.status()?.accounts.length ? "已有账号请在下方重新授权，无需重复添加。" : "连接个人账号或工作区，使用 ChatGPT 套餐额度。"}</span>
        </div>
      }>
        {(attempt) => (
          <section class="chatgpt-auth-steps" aria-labelledby="chatgpt-authorization-title">
            <div class="chatgpt-auth-heading">
              <h3
                id="chatgpt-authorization-title" tabindex="-1"
                ref={(title) => queueMicrotask(() => title.isConnected && title.focus())}
              >
                {attempt.accountName ? `重新授权 · ${attempt.accountName}` : "等待 ChatGPT 授权"}
              </h3>
              <span class="admin-note">
                {new Date(attempt.expiresAt * 1000).toLocaleTimeString("zh-CN")} 前有效
              </span>
            </div>
            <p>1. 在新标签页登录 OpenAI，允许使用 ChatGPT 套餐。请保留本页。</p>
            <Show when={attempt.href} fallback={
              <p class="admin-note">请回到已打开的 OpenAI 标签页继续。若已关闭，请取消本次授权后重新开始。</p>
            }>
              <a class="primary chatgpt-auth-link" href={attempt.href} target="_blank" rel="noopener noreferrer">
                Continue with ChatGPT
              </a>
            </Show>
            <div class="chatgpt-auth-remote">
              <strong>2. 登录后显示“无法连接 127.0.0.1”？</strong>
              <p>这是浏览器所在电脑的地址。无需刷新错误页，复制地址栏里的完整网址，回到这里粘贴即可。</p>
              <Show when={attempt.loopback !== false}>
                <p class="admin-note">在服务器本机登录或已转发端口时会自动完成，不用粘贴。</p>
              </Show>
            </div>
            <label for="chatgpt-final-url">完整回调网址</label>
            <input
              id="chatgpt-final-url" type="password" autocomplete="off" spellcheck={false}
              autocapitalize="off" required aria-describedby="chatgpt-url-security"
              value={flow.redirect()} disabled={!!flow.busy()}
              onInput={(event) => flow.setRedirect(event.currentTarget.value)}
            />
            <p class="admin-note" id="chatgpt-url-security">复制包括问号后所有参数的最终网址。仅在此处粘贴，不要分享、截图或记录。</p>
            <div class="admin-actions">
              <button type="submit" class="primary" disabled={!!flow.busy() || !flow.redirect().trim()}>
                {flow.busy() === "callback" ? "正在验证…" : "完成授权"}
              </button>
              <button
                type="button" disabled={!!flow.busy() && flow.busy() !== "callback"}
                onClick={() => void flow.cancel()}
              >
                {flow.busy() === "cancel" ? "正在取消…" : "取消授权"}
              </button>
            </div>
            <Show when={attempt.loopback && attempt.port}>
              <details class="chatgpt-auth-forward">
                <summary>可选：通过 SSH 自动回调</summary>
                <p>在浏览器所在设备上，登录 OpenAI 前先连接服务器。将以下参数放在 ssh 命令与服务器地址之间：</p>
                <code> -N -o ExitOnForwardFailure=yes -L 127.0.0.1:{attempt.port}:127.0.0.1:{attempt.port}</code>
                <p>保持连接直到授权结束。本次端口为 {attempt.port}，无需向公网开放。若端口被占用，直接使用上方粘贴方式。</p>
              </details>
            </Show>
          </section>
        )}
      </Show>
      <Show when={flow.notice()}>{(message) => <p role="status" class="admin-note">{message()}</p>}</Show>
      <Show when={flow.refreshError()}>{(message) => <p role="alert" class="admin-error">{message()}</p>}</Show>
      <Show when={flow.error()}>{(message) => <p role="alert" class="admin-error">{message()}</p>}</Show>
    </form>
  );
}

function Welcome(props: { flow: ChatgptFlow }) {
  const flow = props.flow;
  return (
    <dialog
      class="chatgpt-auth-welcome" aria-labelledby="chatgpt-welcome-title"
      ref={(dialog) => queueMicrotask(() => { if (dialog.isConnected && !dialog.open) dialog.showModal(); })}
      onCancel={(event) => { event.preventDefault(); void flow.acknowledge(); }}
    >
      <div class="admin-card">
        <h2 id="chatgpt-welcome-title">You're using your ChatGPT plan</h2>
        <p>此服务器上绑定 ChatGPT 订阅的角色会使用你的 ChatGPT 套餐或 credits，费用与应用和 API key 分开。</p>
        <p><a href={usageUrl} target="_blank" rel="noopener noreferrer">Manage usage · 管理用量和应用权限</a></p>
        <Show when={flow.error()}>{(message) => <p role="alert" class="admin-error">{message()}</p>}</Show>
        <button type="button" class="primary" autofocus disabled={!!flow.busy()} onClick={() => void flow.acknowledge()}>
          Got it · 知道了
        </button>
      </div>
    </dialog>
  );
}

export function ChatgptConnection(props: { api: AdminApi }) {
  const flow = createChatgptConnection(props.api);
  const rows = createMemo(() => {
    const status = flow.status();
    return status ? accountRows(status) : [];
  });
  const summary = createMemo(() => {
    if (!flow.status()) return flow.refreshError() ? "账号状态未知" : "正在读取账号…";
    if (flow.status()?.connected) return "套餐已授权，后续订阅请求使用当前账号。";
    if (rows().some((row) => row.kind === "identity")) return "仅完成身份登录。请重新授权并允许使用 ChatGPT 套餐用量。";
    return "尚未连接可用的 ChatGPT 套餐。";
  });
  const locked = () => !!flow.busy() || !!flow.attempt();

  onMount(() => { void flow.refresh(); });
  onCleanup(flow.dispose);
  createEffect(() => {
    const attempt = flow.attempt();
    if (!attempt) return;
    const poll = () => { void flow.poll(); };
    const interval = window.setInterval(poll, 1500);
    window.addEventListener("focus", poll);
    onCleanup(() => {
      window.clearInterval(interval);
      window.removeEventListener("focus", poll);
    });
  });

  return (
    <section class="admin-card chatgpt-auth" aria-labelledby="chatgpt-accounts-title">
      <header class="admin-section-heading">
        <div>
          <h2 id="chatgpt-accounts-title">ChatGPT 订阅</h2>
          <p role="status">{summary()}</p>
        </div>
        <button type="button" disabled={flow.refreshing() || !!flow.busy()} onClick={() => void flow.refresh()}>
          刷新状态
        </button>
      </header>
      <Authorization flow={flow} />
      <Show when={rows().length}>
        <ul class="chatgpt-auth-accounts">
          <For each={rows()}>{(row) => (
            <li>
              <div class="chatgpt-auth-name">
                <strong>{row.name}</strong>
                <span class={row.kind === "active" ? "admin-badge" : "admin-note"}>{accountState[row.kind]}</span>
              </div>
              <div class="admin-actions" role="group" aria-label={row.name}>
                <Show when={row.kind === "saved"}>
                  <button type="button" disabled={locked()} onClick={() => void flow.select(row.id)}>切换至此账号</button>
                </Show>
                <button type="button" classList={{ primary: row.kind === "reauthorize" || row.kind === "identity" }}
                  disabled={locked()} onClick={() => void flow.begin(row)}>重新授权</button>
                <Show when={row.kind === "active" || row.kind === "identity"}>
                  <button type="button" disabled={locked()} onClick={() => {
                    if (window.confirm(`退出「${row.name}」？会话将被清除，保留本地注册记录以便重新授权。`)) void flow.logout(row.id);
                  }}>退出当前账号</button>
                </Show>
                <Show when={row.kind === "reauthorize"}>
                  <button type="button" class="danger" disabled={locked()} onClick={() => {
                    if (window.confirm(`移除「${row.name}」的本地记录？不会删除 OpenAI 侧的应用，重新添加可能会创建新的应用注册。`)) void flow.remove(row.id);
                  }}>移除本地记录</button>
                </Show>
              </div>
            </li>
          )}</For>
        </ul>
      </Show>
      <div class="chatgpt-auth-usage">
        <p>订阅请求使用账号允许的 ChatGPT 套餐或 credits，和 API key 分开计费。</p>
        <a href={usageUrl} target="_blank" rel="noopener noreferrer">Manage usage · 管理用量和应用权限</a>
        <Show when={flow.status()?.connected}>
          <p>接下来到<a href="#models">模型库</a>刷新此账号的模型目录，上架模型后再绑定角色。</p>
        </Show>
        <details>
          <summary>用量、授权与本地记录</summary>
          <p>未提供的余额、额度和费用均为未知，不代表免费。达到订阅限额时不会自动改用 API key。</p>
          <p>只有管理员能连接。授权凭证仅保存在本服务器，不会自动更改已有角色或默认角色。</p>
          <p>已保存的会话须先切换再退出，之后可移除本地记录。移除不会删除 OpenAI 侧的应用，请在 ChatGPT 设置中管理权限。</p>
        </details>
      </div>
      <Show when={flow.status()?.connected && flow.status()?.welcome_required}>
        <Welcome flow={flow} />
      </Show>
    </section>
  );
}
