import type { ResourcePack } from "./api";

type Assets = ResourcePack["assets"];
const pageSize = 24;

export function matchingAssets(assets: Assets, query: string) {
  const term = query.trim().toLocaleLowerCase();
  return term ? assets.filter((asset) => asset.name.toLocaleLowerCase().includes(term)) : assets;
}

export function assetPage(assets: Assets, requested: number) {
  const count = Math.ceil(assets.length / pageSize);
  const index = Math.max(0, Math.min(requested, count - 1));
  const items = count <= 1 ? assets : assets.slice(index * pageSize, (index + 1) * pageSize);
  return { count, index, items };
}
