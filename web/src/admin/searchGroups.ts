import type { ListedModel, Provider, SearchGroup, SearchGroupSpec, SearchMode, SearchService } from "./api";
import { bindingIssue, effortLevels } from "./characterDraft";
import { bounded, fields } from "./searchDrafts";

export interface GroupDirectory {
  services: SearchService[];
  models: ListedModel[];
  providers: Provider[];
}

export const modeNames: Record<SearchMode, string> = {
  parallel: "并行搜索", sequential: "依次搜索", fallback: "按需补搜",
};

export function groupLabel(group: SearchGroup, models: ListedModel[]) {
  const kind = group.implicit ? "单引擎" : `${modeNames[group.mode]} · ${group.engines.length} 个引擎`;
  const model = group.helper && models.find((entry) => entry.id === group.helper?.model_id);
  const helper = group.helper ? ` · 辅助：${model?.display_name ?? group.helper.model_id}` : "";
  const status = !group.enabled ? "（已停用）" : !group.connected ? "（不可用）" : "";
  return `${group.name}${status} · ${kind}${helper}`;
}

export function engineLabel(service: SearchService) {
  const kind = service.kind === "deepseek" ? "DeepSeek" : `GPT · ${service.model || "引擎默认模型"}`;
  const auth = service.auth_mode === "shared_chatgpt" ? "订阅" : "API";
  const status = !service.enabled ? "（已停用）" : !service.connected ? "（未连接）" : "";
  return `${service.name}${status} · ${kind} · ${auth}`;
}

export function createGroupDraft(initial: SearchGroup | null, copy: boolean, directory: GroupDirectory) {
  const helper = initial?.helper;
  const form = fields({
    name: copy && initial ? `${Array.from(initial.name).slice(0, 95).join("")} · 副本` : initial?.name ?? "",
    enabled: initial?.enabled ?? true, mode: initial?.mode ?? "parallel", degrade: initial?.degrade ?? true,
    engines: initial?.engines.map(({ service_id, limit }) => ({ service_id, limit: String(limit) })) ?? [],
    max_results: String(initial?.max_results ?? 10), search_budget: String(initial?.search_budget ?? 4),
    fetch_budget: String(initial?.fetch_budget ?? 2), timeout_secs: String(Math.min(initial?.timeout_secs ?? 30, 120)),
    useHelper: !!helper, model_id: helper?.model_id ?? "", effort: helper?.effort ?? "",
    threshold_tokens: String(helper?.threshold_tokens ?? 2000), max_tokens: String(helper?.max_tokens ?? 1024),
    prompt: helper?.prompt ?? "", fallback: helper?.fallback ?? true,
  });
  function add(service_id: string) {
    const { engines } = form.value();
    if (!service_id || engines.length >= 8 || engines.some((entry) => entry.service_id === service_id)) return;
    form.update({ engines: [...engines, { service_id, limit: "5" }] });
  }
  function move(index: number, delta: -1 | 1) {
    const engines = form.value().engines.slice();
    const target = index + delta;
    if (target < 0 || target >= engines.length) return;
    [engines[index], engines[target]] = [engines[target], engines[index]];
    form.update({ engines });
  }
  function remove(index: number) {
    form.update({ engines: form.value().engines.filter((_, i) => i !== index) });
  }
  function limit(index: number, limit: string) {
    const engines = form.value().engines.slice();
    engines[index] = { ...engines[index], limit };
    form.update({ engines });
  }
  function payload(): SearchGroupSpec {
    const draft = form.value();
    const name = draft.name.trim();
    if (!name || Array.from(name).length > 100) throw new Error("组合名称须为 1–100 个字符。");
    if (!draft.engines.length) throw new Error("请至少添加一个搜索引擎。");
    const engines = draft.engines.map(({ service_id, limit }) => {
      const service = directory.services.find((entry) => entry.id === service_id);
      if (!service) throw new Error("组合中的引擎已不存在，请先移除。");
      return { service_id, limit: bounded(limit, service.kind === "gpt" ? 10 : 50, `${service.name} 的结果上限`) };
    });
    if (draft.useHelper) {
      const model = directory.models.find((entry) => entry.id === draft.model_id);
      const issue = bindingIssue(draft.model_id, model, directory.providers);
      if (issue) throw new Error(`${issue}，请选择可用的辅助模型。`);
      if (draft.effort && !effortLevels(model).includes(draft.effort)) throw new Error("辅助模型不支持此思考档位，请重新选择。");
      if (Array.from(draft.prompt).length > 4000) throw new Error("辅助提示词不能超过 4000 个字符。");
    }
    return {
      name, enabled: draft.enabled, mode: draft.mode, degrade: draft.degrade, engines,
      max_results: bounded(draft.max_results, 50, "合并结果上限"),
      search_budget: bounded(draft.search_budget, 16, "每轮搜索次数", engines.length),
      fetch_budget: bounded(draft.fetch_budget, 16, "每轮读取网页次数", 0),
      timeout_secs: bounded(draft.timeout_secs, 120, "单次超时"),
      helper: draft.useHelper ? {
        model_id: draft.model_id, effort: draft.effort || null, prompt: draft.prompt, fallback: draft.fallback,
        threshold_tokens: bounded(draft.threshold_tokens, 64000, "整理阈值", 0),
        max_tokens: bounded(draft.max_tokens, 8192, "最大输出", 64),
      } : null,
    };
  }
  return { ...form, add, move, remove, limit, payload };
}
