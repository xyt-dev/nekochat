import { For, Show } from "solid-js";
import type { SearchGroup, SearchGroupResponse, SearchResponse, SearchService } from "./api";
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

const helperStates = {
  off: "未启用", skipped: "未达到整理条件，已跳过", complete: "已整理", fallback: "整理失败，已使用原始结果",
};
const attempts: Record<string, string> = { complete: "成功", error: "失败", cancelled: "已取消", skipped: "已跳过" };

function SearchResult(props: { result: SearchResponse | SearchGroupResponse; services: SearchService[] }) {
  const { result } = props;
  return (
    <section class="admin-search-result" aria-label="真实搜索结果">
      {"attempts" in result ? <>
        <p role="status">耗时 {result.elapsed_ms} ms · 辅助模型：{helperStates[result.helper_status]}</p>
        <div class="admin-actions">
          <For each={result.attempts}>{(attempt) => (
            <span class="admin-badge">
              {props.services.find((item) => item.id === attempt.service_id)?.name ?? attempt.service_id}
              {` · ${attempts[attempt.status] ?? attempt.status} · ${attempt.count} 条`}
            </span>
          )}</For>
        </div>
        <p class="admin-note">引擎返回条数为合并前统计。请求、token 与费用请查看「搜索用量」。</p>
      </> : <>
        <p class="admin-note" role="status">
          查询：{result.query} · {new Date(result.retrieved_at_ms).toLocaleString()}
        </p>
        <UsageDetails usage={result.usage} />
      </>}
      <Show when={props.result.summary}>
        <h4>{"helper_status" in result && result.helper_status === "complete" ? "辅助模型整理结果" : "提供商生成的回答"}（非网页原文）</h4>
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

export function SearchServiceTest(props: { service: SearchService | SearchGroup; services: SearchService[]; test: SearchTestState }) {
  const { service, test } = props;
  const group = "engines" in service;
  const subscription = !group && service.auth_mode === "shared_chatgpt";
  return (
    <details class="admin-search-test" onToggle={(event) => { if (!event.currentTarget.open) test.setConsent(false); }}>
      <summary>{group ? "测试搜索组合 · 真实调用" : "真实搜索测试"} · {subscription ? "消耗订阅额度" : "可能计费"}</summary>
      <p class="admin-note">
        {group ? `按已保存的策略将搜索词发给相应引擎。${service.helper ? "达到整理条件还会将搜索词和结果发送给辅助模型。" : ""}各次请求分别计费或消耗订阅额度，失败也可能收费。`
          : "将向提供商发送问题。失败也可能产生费用或消耗额度，不会自动重试或切换服务。"}
      </p>
      <Show when={service.enabled && service.connected} fallback={
        <p class="admin-note">{group ? "请先启用组合并检查引擎及辅助模型的连接。" : !service.enabled ? "请先启用引擎。" : subscription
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
              我确认发起本次真实搜索，并{group ? "承担各项费用或订阅额度消耗" : subscription ? "消耗 ChatGPT 订阅额度" : "承担可能的 API 费用"}
            </label>
          </fieldset>
          <button type="submit" disabled={test.disabled() || !test.consent() || !test.query().trim()}>
            {test.pending() ? (test.result() || test.error() ? "刷新用量中…" : "搜索中…") : "执行真实搜索"}
          </button>
        </form>
      </Show>
      <Show when={test.error()}><p class="admin-error" role="alert">{test.error()}</p></Show>
      <Show when={test.result()} keyed>{(result) => <SearchResult result={result} services={props.services} />}</Show>
    </details>
  );
}
