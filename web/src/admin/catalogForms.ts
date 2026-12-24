import {
  newModelProtocol, type ListedModel, type ModelDefaults, type ModelSpec,
  type Provider, type ProviderProtocol, type ProviderWrite,
} from "./api";

export const subscriptionKey = "chatgpt-subscription";
export const protocolNames: Record<ModelSpec["protocol"], string> = {
  chat_completions: "Chat Completions", responses: "Responses", chatgpt_responses: "ChatGPT Responses",
};

export interface ProviderDraft {
  key: string;
  label: string;
  base_url: string;
  models_url: string;
  session_header: string;
  protocol: ProviderProtocol;
  inferred: boolean;
  mixed: boolean;
}

export function providerDraft(site: Provider | null, models: ListedModel[]): ProviderDraft {
  const protocols = new Set<ProviderProtocol>();
  if (site && !site.protocol) {
    for (const model of models) {
      if (model.provider === site.key && model.protocol !== "chatgpt_responses") protocols.add(model.protocol);
    }
  }
  const protocol: ProviderProtocol = site?.protocol ?? (protocols.size === 1 && protocols.has("responses")
    ? "responses" : "chat_completions");
  return {
    key: site?.key ?? "", label: site?.label ?? "", base_url: site?.base_url ?? "",
    models_url: site?.models_url ?? "", session_header: site?.session_header ?? "", protocol,
    inferred: protocols.size === 1, mixed: protocols.size > 1,
  };
}

function endpoint(value: string) {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error("请填写完整的 HTTP 或 HTTPS 地址"); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("地址不能包含凭据、查询参数或片段，请单独填写 API Key");
  }
  return value;
}

export function providerRequest(draft: ProviderDraft, credential: string, hasKey: boolean): ProviderWrite {
  const key = draft.key.trim();
  const secret = credential.trim();
  if (!key) throw new Error("请填写站点标识");
  if (!hasKey && !secret) throw new Error("请填写 API Key");
  return {
    key, label: draft.label.trim() || key, protocol: draft.protocol,
    base_url: endpoint(draft.base_url.trim()),
    models_url: draft.models_url.trim() ? endpoint(draft.models_url.trim()) : null,
    session_header: draft.session_header.trim() || null,
    ...(secret ? { api_key: secret } : {}),
  };
}

export function needsKeyConfirmation(site: Provider | null, request: ProviderWrite) {
  if (!site?.has_api_key || request.api_key) return false;
  if (!site.base_url) return true;
  return new URL(site.base_url).origin !== new URL(request.base_url).origin
    || new URL(site.models_url || site.base_url).origin !== new URL(request.models_url || request.base_url).origin;
}

export type ModelDraft = Omit<ModelSpec, "context_window" | "sort" | "price"> & {
  context_window: string;
  sort: string;
  price: Record<keyof ModelSpec["price"], string>;
};

function rates(price: ModelSpec["price"], previous?: ModelDraft["price"]) {
  return {
    cached_in: price.cached_in?.toString() ?? previous?.cached_in ?? "",
    uncached_in: price.uncached_in?.toString() ?? previous?.uncached_in ?? "",
    output: price.output?.toString() ?? previous?.output ?? "",
  };
}

export function modelDraft(model: ModelSpec, site?: Provider): ModelDraft {
  const protocol = protocolFixed(site) ? newModelProtocol(site, model.protocol, model.upstream_id) : model.protocol;
  return {
    provider: model.provider, upstream_id: model.upstream_id, display_name: model.display_name,
    sort: String(model.sort), protocol, vision: model.vision,
    reasoning: forProtocol({ ...model.reasoning, levels: [...model.reasoning.levels] }, protocol),
    context_window: model.context_window?.toString() ?? "", price: rates(model.price),
  };
}

export function protocolFixed(site?: Provider) {
  if (site?.key === subscriptionKey) return true;
  if (!site?.base_url) return false;
  const host = new URL(site.base_url).hostname;
  return host === "api.deepseek.com" || host === "opencode.ai";
}

export function forProtocol(reasoning: ModelSpec["reasoning"], protocol: ModelSpec["protocol"]): ModelSpec["reasoning"] {
  return reasoning.style === "deepseek" && protocol !== "chat_completions"
    ? { ...reasoning, style: "effort" } : reasoning;
}

export function changeModelTarget(draft: ModelDraft, site: Provider, upstream: string): ModelDraft {
  const changed = site.key !== draft.provider || upstream.trim() !== draft.upstream_id.trim();
  // Retain an individual model's override, but not when switching sites or using a native endpoint.
  const protocol = site.key !== draft.provider || protocolFixed(site)
    ? newModelProtocol(site, "chat_completions", upstream.trim()) : draft.protocol;
  return {
    ...draft, provider: site.key, upstream_id: upstream, protocol,
    reasoning: forProtocol(draft.reasoning, protocol),
    context_window: changed ? "" : draft.context_window,
    price: changed || site.key === subscriptionKey ? { cached_in: "", uncached_in: "", output: "" } : draft.price,
  };
}

export function adoptMetadata(draft: ModelDraft, found: ModelDefaults, pricesOnly: boolean): ModelDraft {
  const price = draft.provider === subscriptionKey ? draft.price : rates(found.price, draft.price);
  if (pricesOnly) return { ...draft, price };
  return {
    ...draft, price, display_name: found.display_name, vision: found.vision,
    context_window: found.context_window?.toString() ?? draft.context_window,
    reasoning: forProtocol({ ...found.reasoning, levels: [...found.reasoning.levels] }, draft.protocol),
  };
}

function capacity(value: string) {
  if (!value.trim()) return null;
  const match = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(value.trim());
  const power = match?.[2]?.toLowerCase() === "m" ? 6 : match?.[2] ? 3 : 0;
  const count = match ? Number(`${match[1]}e${power}`) : NaN;
  if (!Number.isSafeInteger(count) || count <= 0) throw new Error("上下文窗口须为正整数，可用 K 或 M");
  return count;
}

function rate(value: string, name: string) {
  if (!value.trim()) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || !/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    throw new Error(`${name}单价须为非负数，未知请留空`);
  }
  return amount;
}

export function modelSpec(draft: ModelDraft): ModelSpec {
  const sort = Number(draft.sort);
  if (!draft.upstream_id.trim() || !draft.display_name.trim()) throw new Error("请填写模型 ID 和显示名");
  if (!draft.sort.trim() || !Number.isSafeInteger(sort)) throw new Error("排序必须是整数");
  const { style, levels, default: level } = draft.reasoning;
  if (style !== "none" && !levels.length) throw new Error("请选择或添加思考档位");
  if (style !== "none" && level && !levels.includes(level)) throw new Error("默认思考档位必须在已选档位中");
  return {
    provider: draft.provider, upstream_id: draft.upstream_id.trim(), display_name: draft.display_name.trim(),
    protocol: draft.protocol, sort, vision: draft.vision, context_window: capacity(draft.context_window),
    reasoning: style === "none" ? { style, levels: [], default: null } : { style, levels, default: level },
    price: {
      cached_in: rate(draft.price.cached_in, "缓存输入"), uncached_in: rate(draft.price.uncached_in, "无缓存输入"),
      output: rate(draft.price.output, "输出"),
    },
  };
}
