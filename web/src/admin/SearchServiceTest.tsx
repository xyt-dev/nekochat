import { For, Show } from "solid-js";
import type { SearchResponse, SearchService } from "./api";
import type { SearchTestState } from "./searchSettings";
import { UsageDetails } from "./SearchUsagePanel";

function citationUrl(value: string) {
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
}

function SearchResult(props: { result: SearchResponse }) {
  return (
    <section class="admin-search-result" aria-label="真实搜索结果">
      <p class="admin-note" role="status">
        查询：{props.result.query} · {new Date(props.result.retrieved_at_ms).toLocaleString()}
      </p>
      <UsageDetails usage={props.result.usage} />
      <Show when={props.result.summary}>
        <h4>提供商生成的回答（非网页原文）</h4>
        <pre class="admin-search-text">{props.result.summary}</pre>
      </Show>
      <h4>来源（{props.result.sources.length}）</h4>
      <For each={props.result.sources} fallback={<p class="admin-note">上游未返回可引用的来源。</p>}>{(source) => (
        <article class="admin-search-source">
          <h5>[{source.id}] {source.title || "未命名来源"}</h5>
          <Show when={citationUrl(source.url)} fallback={<span class="admin-note">链接无效</span>}>
            {(url) => <a href={url()} target="_blank" rel="noopener noreferrer">{source.url} ↗</a>}
          </Show>
          <Show when={source.published_at}><p class="admin-note">发布时间：{source.published_at}</p></Show>
          <Show when={source.snippet}><p>{source.snippet}</p></Show>
          <Show when={source.summary}>
            <details>
              <summary>提供商生成的摘要（非网页原文）</summary>
              <pre class="admin-search-text">{source.summary}</pre>
            </details>
          </Show>
          <Show when={source.content} fallback={<p class="admin-note">未返回网页正文。</p>}>
            <details>
              <summary>上游提供的网页正文</summary>
              <pre class="admin-search-text">{source.content}</pre>
            </details>
          </Show>
        </article>
      )}</For>
    </section>
  );
}

export function SearchServiceTest(props: { service: SearchService; test: SearchTestState }) {
  const { service, test } = props;
  const subscription = service.auth_mode === "shared_chatgpt";
  return (
    <details class="admin-search-test" onToggle={(event) => { if (!event.currentTarget.open) test.setConsent(false); }}>
      <summary>真实搜索测试 · {subscription ? "消耗订阅额度" : "可能计费"}</summary>
      <p class="admin-note">
        将向提供商发送问题。失败也可能产生费用或消耗额度，不会自动重试或切换服务。
      </p>
      <Show when={service.enabled && service.connected} fallback={
        <p class="admin-note">{!service.enabled ? "请先启用服务。" : subscription
          ? <>请先完成<a href="#accounts">账号连接</a>，再刷新目录。</> : "请先配置 API key。"}</p>
      }>
        <form class="admin-editor" aria-busy={test.pending()} data-dirty={test.consent()}
          onSubmit={(event) => { event.preventDefault(); void test.submit(); }}>
          <fieldset disabled={test.disabled()}>
            <label>
              公开问题（最多 128 个字符，请勿输入隐私信息）
              <input name={`search-query-${service.id}`} required autocomplete="off" value={test.query()}
                onInput={(event) => test.setQuery(event.currentTarget.value)} />
            </label>
            <label class="admin-check">
              <input type="checkbox" required checked={test.consent()}
                onChange={(event) => test.setConsent(event.currentTarget.checked)} />
              我确认发起本次真实搜索，并{subscription ? "消耗 ChatGPT 订阅额度" : "承担可能的 API 费用"}
            </label>
          </fieldset>
          <button type="submit" disabled={test.disabled() || !test.consent() || !test.query().trim()}>
            {test.pending() ? (test.result() || test.error() ? "刷新用量中…" : "搜索中…") : "执行真实搜索"}
          </button>
        </form>
      </Show>
      <Show when={test.error()}><p class="admin-error" role="alert">{test.error()}</p></Show>
      <Show when={test.result()}>{(result) => <SearchResult result={result()} />}</Show>
    </details>
  );
}
