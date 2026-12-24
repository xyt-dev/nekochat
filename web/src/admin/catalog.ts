import { createSignal } from "solid-js";
import { errorMessage, type AdminApi, type Character, type ListedModel, type Provider, type ResourcePack, type Settings } from "./api";

export type CatalogPage = "providers" | "models" | "roles" | "resources";

interface Catalog {
  providers: Provider[];
  models: ListedModel[];
  characters: Character[];
  packs: ResourcePack[];
  settings: Settings;
}

export interface CatalogProps extends Catalog {
  api: AdminApi;
  onCommitted: (message: string, settings?: Settings) => Promise<void>;
}

type Readers = Pick<AdminApi, "providers" | "models" | "characters" | "resourcePacks" | "settings">;

// Keep each view independent: e.g. a broken resource pack can't block editing a site.
async function readCatalog(api: Readers, page: CatalogPage): Promise<Catalog> {
  const roles = page === "roles";
  const resources = page === "resources";
  const [providers, models, characters, packs, settings] = await Promise.all([
    resources ? [] : api.providers(),
    resources ? [] : api.models(),
    roles ? api.characters() : [],
    roles || resources ? api.resourcePacks() : [],
    roles ? api.settings() : { default_character_id: null },
  ]);
  return { providers, models, characters, packs, settings };
}

export function createCatalog(api: Readers, page: CatalogPage) {
  const [data, setData] = createSignal<Catalog>();
  const [error, setError] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  let version = 0;
  let committed = "";

  // Errors stay on the page: a failed GET must not turn a successful write into a second POST.
  async function reload() {
    const request = ++version;
    setLoading(true);
    try {
      const next = await readCatalog(api, page);
      if (request !== version) return;
      setData(next);
      committed = "";
      setError("");
    } catch (failure) {
      if (request !== version) return;
      setError(`${committed ? `${committed}，但列表刷新失败` : "读取配置失败"}：${errorMessage(failure)}`);
    } finally {
      if (request === version) setLoading(false);
    }
  }

  async function onCommitted(message: string, settings?: Settings) {
    committed = message;
    if (settings) setData((previous) => previous && { ...previous, settings });
    await reload();
  }
  return { data, error, loading, reload, onCommitted };
}
