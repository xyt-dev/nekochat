import { createSignal, onCleanup, Show } from "solid-js";
import { localImageUrl } from "../localImages";
import type { AdminApi } from "./api";

export function ProfileAvatar(props: { value: string | null; label: string }) {
  return (
    <Show when={localImageUrl(props.value)} fallback={
      <span class="admin-avatar admin-avatar-placeholder" aria-hidden="true">
        {String.fromCodePoint(props.label.codePointAt(0) ?? 32)}
      </span>
    }>{(url) => <img class="admin-avatar" src={url()} alt="" loading="lazy" decoding="async" />}</Show>
  );
}

export function AvatarInput(props: {
  api: AdminApi;
  name: string;
  value: string | null;
  disabled?: boolean;
  onChange: (value: string | null) => void;
  onUploading: (busy: boolean) => void;
}) {
  const [uploading, setUploading] = createSignal(false);
  const [error, setError] = createSignal("");
  let disposed = false;
  onCleanup(() => { disposed = true; });

  async function upload(file: File) {
    if (uploading() || props.disabled || disposed) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || !file.size || file.size > 2 * 1024 * 1024) {
      setError("请选择不超过 2 MiB 的 PNG、JPEG 或 WebP 图片");
      return;
    }
    setError("");
    setUploading(true);
    props.onUploading(true);
    try {
      const result = await props.api.uploadAvatar(file);
      if (disposed) return;
      const url = localImageUrl(result.url);
      if (url?.startsWith("/api/avatars/")) props.onChange(url);
      else setError("未收到有效的本站头像，请重新上传");
    } catch {
      if (!disposed) setError("头像上传失败，请检查图片后重试");
    } finally {
      if (!disposed) {
        setUploading(false);
        props.onUploading(false);
      }
    }
  }

  return (
    <div class="admin-avatar-editor">
      <label>
        上传头像
        <input
          name={props.name} type="file" accept="image/png,image/jpeg,image/webp"
          disabled={props.disabled || uploading()}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
      </label>
      <p class="admin-note">PNG、JPEG 或 WebP，最大 2 MiB。未设置时显示名称首字。</p>
      <Show when={props.value}>
        <div class="admin-avatar-preview">
          <Show when={localImageUrl(props.value)}>{(url) => (
            <img class="admin-avatar" src={url()} alt="头像预览" decoding="async" />
          )}</Show>
          <button
            type="button" disabled={props.disabled || uploading()}
            onClick={() => { props.onChange(null); setError(""); }}
          >清除头像</button>
        </div>
      </Show>
      <Show when={uploading()}><p role="status">正在上传头像…</p></Show>
      <Show when={error()}><p class="admin-error" role="alert">{error()}</p></Show>
    </div>
  );
}
