import type { BackgroundPosition } from "../api";
import { localImageUrl } from "../localImages";
import type { Character, CharacterParameters, CharacterRecipe, ListedModel, Provider, ResourcePack } from "./api";

export const NUMBER_FIELDS = [
  { key: "temperature", label: "温度（Temperature）", min: 0, max: 2, step: "any" },
  { key: "top_p", label: "Top P", min: 0, max: 1, step: "any" },
  { key: "max_output_tokens", label: "最大输出 token", min: 1, max: 4_294_967_295, step: "1" },
  { key: "seed", label: "随机种子（Seed）", min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER, step: "1" },
  { key: "frequency_penalty", label: "频率惩罚", min: -2, max: 2, step: "any" },
  { key: "presence_penalty", label: "存在惩罚", min: -2, max: 2, step: "any" },
] as const;

type NumberKey = typeof NUMBER_FIELDS[number]["key"];
export interface CharacterDraft extends Record<NumberKey, string> {
  name: string;
  displayName: string;
  prompt: string;
  modelId: string;
  searchServiceId: string;
  enabled: boolean;
  sort: string;
  effort: string;
  stop: string[];
  avatar: string | null;
  background: string;
  opacity: number;
  position: BackgroundPosition;
  packs: string[];
  identity: CharacterRecipe["sticker_identity"];
  frequency: CharacterRecipe["sticker_frequency"];
}

export function characterDraft(role: Character | null): CharacterDraft {
  const params = role?.parameters;
  return {
    name: role?.name ?? "",
    displayName: role?.display_name ?? "",
    prompt: role?.system_prompt ?? "",
    modelId: role?.model_id ?? "",
    searchServiceId: role?.search_service_id ?? "",
    enabled: role?.enabled ?? true,
    sort: String(role?.sort ?? 0),
    effort: params?.effort ?? "",
    temperature: String(params?.temperature ?? ""),
    top_p: String(params?.top_p ?? ""),
    max_output_tokens: String(params?.max_output_tokens ?? ""),
    seed: String(params?.seed ?? ""),
    frequency_penalty: String(params?.frequency_penalty ?? ""),
    presence_penalty: String(params?.presence_penalty ?? ""),
    stop: params?.stop ?? [],
    avatar: role?.avatar ?? null,
    background: role?.background?.url ?? "",
    opacity: role?.background?.opacity ?? 0.15,
    position: role?.background?.position ?? "center",
    packs: role?.resource_packs ?? [],
    identity: role?.sticker_identity ?? "neutral",
    frequency: role?.sticker_frequency ?? "often",
  };
}

export function bindingIssue(modelId: string | null, model: ListedModel | undefined, providers: Provider[]) {
  if (!modelId) return "未绑定模型";
  if (!model) return "模型已下架";
  const provider = providers.find((item) => item.key === model.provider);
  if (!provider) return "站点不存在";
  return provider.connected === false ? "站点未连接" : "";
}

export function effortLevels(model?: ListedModel) {
  return model && model.reasoning.style !== "none" ? model.reasoning.levels : [];
}

export function supportsStop(model?: ListedModel) {
  return !model || model.protocol === "chat_completions";
}

export function supportsNumber(key: NumberKey, model?: ListedModel) {
  if (model?.protocol === "chatgpt_responses") return false;
  return supportsStop(model) || key === "temperature" || key === "top_p" || key === "max_output_tokens";
}

interface ParameterConflict {
  key: NumberKey | "effort" | "stop";
  label: string;
}

// The model may have been edited since the role was saved. Never discard its overrides on selection.
export function parameterConflicts(draft: CharacterDraft, model?: ListedModel) {
  const conflicts: ParameterConflict[] = [];
  if (draft.effort && !effortLevels(model).includes(draft.effort)) {
    conflicts.push({ key: "effort", label: `思考档位（${draft.effort}）` });
  }
  for (const field of NUMBER_FIELDS) {
    if (draft[field.key] && !supportsNumber(field.key, model)) conflicts.push(field);
  }
  if (draft.stop.some(Boolean) && !supportsStop(model)) conflicts.push({ key: "stop", label: "停止序列" });
  return conflicts;
}

export function clearConflicts(conflicts: ParameterConflict[]) {
  const patch: Partial<CharacterDraft> = {};
  for (const { key } of conflicts) {
    if (key === "stop") patch.stop = [];
    else patch[key] = "";
  }
  return patch;
}

export function missingPacks(ids: string[], packs: ResourcePack[]) {
  return ids.filter((id) => !packs.some((pack) => pack.id === id));
}

function generationParameters(draft: CharacterDraft, model?: ListedModel) {
  if (parameterConflicts(draft, model).length) throw new Error("请先处理模型参数冲突");
  const parameters: CharacterParameters = {};
  if (draft.effort) parameters.effort = draft.effort;
  for (const field of NUMBER_FIELDS) {
    const raw = draft[field.key].trim();
    if (!raw) continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < field.min || value > field.max ||
        (field.step === "1" && !Number.isSafeInteger(value))) {
      throw new Error(`请在「生成参数」中检查${field.label}（${field.min} 至 ${field.max}）`);
    }
    parameters[field.key] = value;
  }
  const stop = draft.stop.filter(Boolean);
  if (stop.length > 4) throw new Error("最多设置 4 条停止序列");
  if (stop.length) parameters.stop = stop;
  return parameters;
}

export function characterRecipe(
  draft: CharacterDraft,
  catalog: { models: ListedModel[]; providers: Provider[]; packs: ResourcePack[] },
): CharacterRecipe {
  const name = draft.name.trim();
  const displayName = draft.displayName.trim();
  if (!name || !displayName) throw new Error("请填写内部名称和公开显示名");
  const sort = Number(draft.sort);
  if (!draft.sort.trim() || !Number.isSafeInteger(sort)) throw new Error("排序必须为整数");
  const model = catalog.models.find((item) => item.id === draft.modelId);
  const issue = bindingIssue(draft.modelId, model, catalog.providers);
  if (draft.modelId && issue) throw new Error(`${issue}，请选择可用模型或取消绑定`);
  if (missingPacks(draft.packs, catalog.packs).length) throw new Error("请移除未加载的资源包");
  if (draft.avatar && !localImageUrl(draft.avatar)?.startsWith("/api/avatars/")) {
    throw new Error("请在「头像与背景」中清除或重新上传头像");
  }
  const url = localImageUrl(draft.background);
  if (draft.background && !url?.startsWith("/api/backgrounds/") && !url?.startsWith("/api/resources/")) {
    throw new Error("请在「头像与背景」中清除或更换背景");
  }
  if (!Number.isFinite(draft.opacity) || draft.opacity < 0 || draft.opacity > 1) {
    throw new Error("背景不透明度必须在 0 到 1 之间");
  }
  return {
    name, display_name: displayName, system_prompt: draft.prompt, model_id: draft.modelId || null,
    search_service_id: draft.searchServiceId || null, parameters: generationParameters(draft, model),
    enabled: draft.enabled, sort, avatar: draft.avatar,
    background: url ? { url, opacity: draft.opacity, position: draft.position } : null,
    resource_packs: draft.packs, sticker_identity: draft.identity, sticker_frequency: draft.frequency,
  };
}
