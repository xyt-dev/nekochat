import { createSignal, type Accessor } from "solid-js";
import { AdminError, type AdminApi, type ChatgptAuthorization, type ChatgptStatus } from "./api";

export type ChatgptApi = Pick<AdminApi, Extract<keyof AdminApi, `chatgpt${string}`>>;
export interface AccountRow {
  id: string;
  name: string;
  kind: "active" | "identity" | "saved" | "reauthorize";
}

export function accountRows(status: ChatgptStatus): AccountRow[] {
  const counts = new Map<string, number>();
  const rows = status.accounts.map(({ client_id: id, label, connected }): AccountRow => {
    const suffix = ` · ${id}`;
    const title = label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
    const name = title && title !== id ? title : "ChatGPT 账号";
    counts.set(name, (counts.get(name) ?? 0) + 1);
    // Account-level connected means a credential exists, not that it has the plan scope.
    let kind: AccountRow["kind"] = connected ? "saved" : "reauthorize";
    if (connected && id === status.active_client_id) kind = status.connected ? "active" : "identity";
    return { id, name, kind };
  });
  const seen = new Map<string, number>();
  for (const row of rows) {
    if (counts.get(row.name) === 1) continue;
    const masked = row.id.length > 6 ? ` · …${row.id.slice(-4)}` : "";
    const index = (seen.get(row.name) ?? 0) + 1;
    seen.set(row.name, index);
    row.name += `（${index}）${masked}`;
  }
  return rows;
}

interface Attempt {
  expiresAt: number;
  // A status read after reload only supplies expiry. Never persist or reconstruct the sign-in URL.
  href?: string;
  port?: string;
  loopback?: boolean;
  registration?: boolean;
  accountName?: string;
}

function loopback(url: URL) {
  return url.protocol === "http:" && url.hostname === "127.0.0.1" && Number(url.port) > 0
    && url.pathname === "/auth/callback" && !url.username && !url.password && !url.href.includes("#");
}

function loginAttempt(login: ChatgptAuthorization, account?: AccountRow): Attempt {
  const url = new URL(login.authorization_url);
  const redirects = url.searchParams.getAll("redirect_uri");
  const callback = new URL(redirects[0]);
  if (url.origin !== "https://auth.openai.com" || url.pathname !== "/api/accounts/authorize"
    || url.username || url.password || url.hash || redirects.length !== 1 || !loopback(callback) || callback.search) {
    throw new AdminError(400, "授权地址不受信任，请取消本次授权后重试。");
  }
  return {
    expiresAt: login.expires_at, href: url.href, port: callback.port, loopback: login.loopback_available,
    registration: !account, accountName: account?.name,
  };
}

function callbackIssue(value: string, attempt: Attempt) {
  let url: URL;
  try { url = new URL(value); }
  catch { return "请从地址栏复制完整的最终回调网址。"; }
  if (!loopback(url) || (attempt.port && url.port !== attempt.port)) {
    return "地址不符，请复制本次登录后以 127.0.0.1 开头的完整回调网址。";
  }
  // The server checks state, account, expiry and the one-time code, including on denial.
  const fields = url.searchParams;
  if (!fields.get("state")?.trim() || (!fields.has("error") && !fields.get("code")?.trim())) {
    return "回调网址不完整，请复制地址栏中的全部内容，包括问号后的参数。";
  }
  if (attempt.registration && !fields.has("error") && !fields.get("client_id")?.trim()) {
    return "新账号的回调缺少注册信息，请复制完整网址。";
  }
  return "";
}

function safeMessage(message: string) {
  return /:\/\/|(?:code|state|client_id|token)=/i.test(message) ? "授权请求失败，请刷新状态后重试。" : message;
}

type Operation = "start" | "callback" | "cancel" | "select" | "logout" | "remove" | "acknowledge";

export interface ChatgptFlow {
  status: Accessor<ChatgptStatus | null>;
  attempt: Accessor<Attempt | null>;
  redirect: Accessor<string>;
  busy: Accessor<Operation | null>;
  refreshing: Accessor<boolean>;
  refreshError: Accessor<string>;
  notice: Accessor<string>;
  error: Accessor<string>;
  setRedirect(value: string): void;
  refresh(): Promise<void> | undefined;
  poll(): Promise<void> | undefined;
  begin(account?: AccountRow): Promise<void> | undefined;
  finish(): Promise<void> | undefined;
  cancel(): Promise<void> | undefined;
  select(id: string): Promise<void>;
  logout(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  acknowledge(): Promise<void>;
  dispose(): void;
}

export function createChatgptConnection(api: ChatgptApi): ChatgptFlow {
  const [status, setStatus] = createSignal<ChatgptStatus | null>(null);
  const [attempt, setAttempt] = createSignal<Attempt | null>(null);
  const [redirect, updateRedirect] = createSignal("");
  const [busy, setBusy] = createSignal<Operation | null>(null);
  const [refreshing, setRefreshing] = createSignal(false);
  const [issue, setIssue] = createSignal("");
  const [refreshError, setRefreshError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  let disposed = false;
  let revision = 0;

  function replaceAttempt(next: Attempt | null) {
    updateRedirect("");
    setIssue("");
    setNotice("");
    setAttempt(next);
  }

  function accept(next: ChatgptStatus) {
    const previous = attempt();
    if (next.pending && next.expires_at !== null) {
      // Browser and server clocks need not agree. The server checks expiry and one-time use.
      if (next.expires_at !== previous?.expiresAt) replaceAttempt({ expiresAt: next.expires_at });
    } else if (previous) {
      replaceAttempt(null);
      if (!next.connected && !next.error) setNotice("授权已过期或结束，请重新开始。");
    }
    setStatus(next);
    setRefreshError("");
  }

  async function readStatus(ticket: number) {
    setRefreshing(true);
    try {
      const next = await api.chatgptStatus();
      if (ticket === revision) accept(next);
    } catch {
      if (ticket === revision) setRefreshError("无法读取最新账号状态，请检查网络后刷新。");
    } finally {
      if (ticket === revision) setRefreshing(false);
    }
  }

  function refresh() {
    if (disposed || busy() || refreshing()) return;
    if (!attempt()) setIssue("");
    return readStatus(++revision);
  }

  function poll() {
    if (attempt()) return refresh();
  }

  // Writes supersede reads. Cancellation can also interrupt a running code exchange.
  async function write<T>(kind: Operation, request: () => Promise<T>, apply: (value: T) => void) {
    if (disposed || (busy() && !(kind === "cancel" && busy() === "callback"))) return;
    const ticket = ++revision;
    const previous = attempt();
    const before = status();
    setRefreshing(false);
    setBusy(kind);
    setIssue("");
    setNotice("");
    if (kind === "cancel") updateRedirect("");
    try {
      const result = await request();
      if (ticket !== revision) return;
      apply(result);
      if (kind === "cancel") {
        await readStatus(ticket);
        if (ticket !== revision || refreshError() || attempt()) return;
        setNotice(status()?.connected ? "授权流程已结束，当前套餐已连接。" : "本次授权流程已结束。");
      }
    } catch (failure) {
      // A failed callback may have consumed the attempt, or the browser may have finished it locally.
      if (ticket !== revision) return;
      if (kind !== "acknowledge") await readStatus(ticket);
      if (ticket !== revision || (previous && attempt() && previous !== attempt())) return;
      const latest = status();
      if (kind === "callback" && !attempt() && latest?.connected
        && (!before?.connected || latest.active_client_id !== before.active_client_id)) return;
      setIssue(failure instanceof AdminError ? safeMessage(failure.message) : "请求未完成，请刷新状态后重试。");
    } finally {
      if (ticket === revision) setBusy(null);
    }
  }

  function begin(account?: AccountRow) {
    if (!status() || attempt()) return;
    return write("start", () => api.chatgptStart(account?.id ?? null), (login) => {
      replaceAttempt(loginAttempt(login, account));
      setRefreshError("");
      setStatus({ ...status()!, error: null });
    });
  }

  function finish() {
    const pending = attempt();
    if (!pending || busy()) return;
    const value = redirect().trim();
    const problem = callbackIssue(value, pending);
    if (problem) { setIssue(problem); return; }
    return write("callback", () => api.chatgptCallback(value), (next) => {
      replaceAttempt(null);
      accept(next);
    });
  }

  function cancel() {
    if (!attempt()) return;
    return write("cancel", () => api.chatgptCancel(), () => {
      replaceAttempt(null);
      setNotice("已发送取消请求，请核对最新账号状态。");
    });
  }

  return {
    status, attempt, redirect, busy, refreshing, refreshError, notice,
    error: () => issue() || safeMessage(status()?.error ?? ""),
    setRedirect(value: string) { setIssue(""); updateRedirect(value); },
    refresh, poll, begin, finish, cancel,
    select: (id: string) => write("select", () => api.chatgptSelect(id), accept),
    logout: (id: string) => write("logout", () => api.chatgptLogout(id), accept),
    remove: (id: string) => write("remove", () => api.chatgptRemove(id), accept),
    acknowledge: () => write("acknowledge", () => api.chatgptAcknowledge(), () => {
      setStatus({ ...status()!, welcome_required: false });
    }),
    dispose() {
      disposed = true;
      revision++;
      replaceAttempt(null);
    },
  };
}
