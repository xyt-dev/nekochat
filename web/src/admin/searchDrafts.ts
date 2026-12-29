import { createSignal, type Accessor } from "solid-js";
import type { SearchConnection, SearchConnectionWrite, SearchService, SearchServiceWrite } from "./api";

interface ConnectionFields {
  enabled: boolean;
  base_url: string;
  timeout_secs: string;
  max_calls_per_turn: string;
  max_results: string;
  access_token: string;
  admin_token: string;
  clear_access_token: boolean;
  clear_admin_token: boolean;
}

export interface ConnectionDraft {
  saved: SearchConnection;
  value: Accessor<ConnectionFields>;
  dirty: Accessor<boolean>;
  update(patch: Partial<ConnectionFields>): void;
  reset(): void;
  payload(): SearchConnectionWrite;
}

export function fields<T extends object>(initial: T) {
  const [value, setValue] = createSignal(initial);
  const keys = Object.keys(initial) as (keyof T)[];
  const dirty = () => keys.some((key) => value()[key] !== initial[key]);
  const update = (patch: Partial<T>) => setValue((current) => ({ ...current, ...patch }));
  const reset = () => setValue(() => initial);
  return { value, dirty, update, reset };
}

export function bounded(raw: string, max: number, label: string, min = 1) {
  const value = Number(raw);
  if (!raw.trim() || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}须为 ${min}–${max} 的整数。`);
  }
  return value;
}

export function createConnectionDraft(saved: SearchConnection): ConnectionDraft {
  const form = fields({
    enabled: saved.enabled, base_url: saved.base_url, timeout_secs: String(saved.timeout_secs),
    max_calls_per_turn: String(saved.max_calls_per_turn), max_results: String(saved.max_results),
    access_token: "", admin_token: "", clear_access_token: false, clear_admin_token: false,
  });
  function update(patch: Partial<ConnectionFields>) {
    if (patch.clear_access_token) patch.access_token = "";
    if (patch.clear_admin_token) patch.admin_token = "";
    form.update(patch);
  }
  function payload(): SearchConnectionWrite {
    const draft = form.value();
    const access = draft.clear_access_token ? "" : draft.access_token.trim();
    const admin = draft.clear_admin_token ? "" : draft.admin_token.trim();
    const base_url = draft.base_url.trim();
    if (draft.enabled) {
      if (draft.clear_access_token || draft.clear_admin_token) throw new Error("清除令牌前请先停用搜索。");
      if (!base_url || !(access || saved.has_access_token) || !(admin || saved.has_admin_token)) {
        throw new Error("启用搜索需要引擎地址、运行令牌和管理令牌。");
      }
      if (access && access === admin) throw new Error("运行令牌和管理令牌必须不同。");
    }
    return {
      enabled: draft.enabled, base_url,
      timeout_secs: bounded(draft.timeout_secs, 180, "请求超时"),
      max_calls_per_turn: bounded(draft.max_calls_per_turn, 8, "每轮调用次数"),
      max_results: bounded(draft.max_results, 10, "每次结果上限"),
      ...(access && { access_token: access }), ...(admin && { admin_token: admin }),
      clear_access_token: draft.clear_access_token, clear_admin_token: draft.clear_admin_token,
    };
  }
  return { ...form, saved, update, payload };
}

type ServiceFields = Required<Omit<SearchServiceWrite, "model">> & { model: string };

export function createServiceDraft(saved: SearchService | null) {
  const form = fields<ServiceFields>({
    name: saved?.name ?? "", kind: saved?.kind ?? "deepseek", enabled: saved?.enabled ?? true,
    auth_mode: saved?.auth_mode ?? "api_key", model: saved?.model ?? "", api_key: "", clear_api_key: false,
  });
  function update(patch: Partial<ServiceFields>) {
    if (patch.kind && patch.kind !== form.value().kind) {
      patch.auth_mode = patch.kind === "deepseek" ? "api_key" : "shared_chatgpt";
      patch.model = "";
    }
    if (patch.kind || patch.auth_mode) {
      patch.api_key = "";
      patch.clear_api_key = false;
    } else if (patch.clear_api_key) {
      patch.api_key = "";
    }
    form.update(patch);
  }
  function payload(): SearchServiceWrite {
    const draft = form.value();
    const name = draft.name.trim();
    if (!name || Array.from(name).length > 100) throw new Error("引擎名称须为 1–100 个字符。");
    const model = draft.kind === "gpt" ? draft.model.trim() || null : null;
    if (model && !/^[\w.-]{1,100}$/.test(model)) {
      throw new Error("模型标识只能包含英文字母、数字、点、连字符和下划线，最多 100 个字符。");
    }
    const auth_mode = draft.kind === "deepseek" ? "api_key" : draft.auth_mode;
    const clear_api_key = auth_mode === "api_key" && draft.clear_api_key;
    const key = auth_mode === "api_key" && !clear_api_key && draft.api_key.trim();
    return {
      name, kind: draft.kind, enabled: draft.enabled, auth_mode, model,
      ...(key && { api_key: key }), clear_api_key,
    };
  }
  return { ...form, update, payload };
}
