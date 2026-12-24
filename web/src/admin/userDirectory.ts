import { createSignal, onCleanup } from "solid-js";
import { AdminError, type AdminApi, type UserAdmin, type UserChanges, type UserSettings } from "./api";

export function validateAccount(username: string, password: string, creating: boolean) {
  if (!username || Array.from(username).length > 64 || /\p{Cc}/u.test(username)) {
    return "用户名须为 1–64 个字符，不能包含控制字符";
  }
  if (creating || password) {
    const bytes = new TextEncoder().encode(password).byteLength;
    if (bytes < 8 || bytes > 1024) return "密码须为 8–1024 个 UTF-8 字节";
  }
  return "";
}

export function userChanges(user: UserAdmin, username: string, password: string, avatar: string | null): UserChanges {
  const changes: UserChanges = {};
  if (username !== user.username) changes.username = username;
  if (password) changes.password = password;
  if (avatar !== user.avatar) changes.avatar = avatar;
  return changes;
}

type DirectoryApi = Pick<AdminApi, "users" | "userSettings" | "userPassword">;
type UserSnapshot = { users: UserAdmin[]; settings: UserSettings };
type PasswordView = { userId: string; value?: string; error?: string };
type DirectoryPhase = "idle" | "loading" | "saving";

export interface UserDirectory {
  snapshot(): UserSnapshot | null;
  phase(): DirectoryPhase;
  busy(): boolean;
  notice(): string;
  error(): string;
  clearFeedback(): void;
  reload(): Promise<void>;
  mutate(action: () => Promise<string>, onSaved?: () => void): Promise<void>;
  password(): PasswordView | null;
  reveal(user: UserAdmin): Promise<void>;
  hidePassword(): void;
}

export function createUserDirectory(api: DirectoryApi): UserDirectory {
  const [snapshot, setSnapshot] = createSignal<UserSnapshot | null>(null);
  const [phase, setPhase] = createSignal<DirectoryPhase>("idle");
  const [notice, setNotice] = createSignal("");
  const [error, setError] = createSignal("");
  const [password, setPassword] = createSignal<PasswordView | null>(null);
  const busy = () => phase() !== "idle";
  const hidePassword = () => setPassword(null);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    hidePassword();
  });

  async function reveal(user: UserAdmin) {
    if (disposed || busy() || !snapshot() || user.password_storage !== "plain" || password()?.userId === user.id) return;
    // A new request, a refresh, or hiding the password invalidates this exact request.
    const pending = { userId: user.id };
    setPassword(pending);
    try {
      const result = await api.userPassword(user.id);
      if (password() !== pending) return;
      if (result.password_storage === "plain" && result.password !== null) {
        setPassword({ ...pending, value: result.password });
      } else {
        setPassword({ ...pending, error: "此账号无法查看密码原文" });
      }
    } catch {
      if (password() === pending) setPassword({ ...pending, error: "无法查看密码，请刷新后重试" });
    }
  }

  function clearFeedback() {
    setError("");
    setNotice("");
    hidePassword();
  }

  async function read() {
    setPhase("loading");
    setError("");
    hidePassword();
    try {
      const [{ users }, settings] = await Promise.all([api.users(), api.userSettings()]);
      if (!disposed) setSnapshot({ users, settings });
    } catch {
      if (disposed) return;
      // Old login and ownership controls must not remain actionable after a failed refresh.
      setSnapshot(null);
      setError(notice() ? "列表刷新失败，请重新读取用户和设置。" : "无法读取用户和设置，请重试。");
    } finally {
      if (!disposed) setPhase("idle");
    }
  }

  async function reload() {
    if (busy() || disposed) return;
    if (snapshot()) setNotice("");
    await read();
  }

  async function mutate(action: () => Promise<string>, onSaved?: () => void) {
    if (busy() || disposed || !snapshot()) return;
    setPhase("saving");
    clearFeedback();
    let message: string;
    try {
      message = await action();
    } catch (failure) {
      if (disposed) return;
      setError(failure instanceof AdminError && failure.status === 409
        ? "与已有记录冲突，请检查用户名。"
        : "无法确认更改，请检查输入或刷新用户列表。");
      setPhase("idle");
      return;
    }
    if (disposed) return;
    setNotice(message);
    onSaved?.();
    await read();
  }

  return { snapshot, phase, busy, notice, error, clearFeedback, reload, mutate, password, reveal, hidePassword };
}
