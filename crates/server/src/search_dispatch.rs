//! A role's resolved engine set is fixed for the turn. Each upstream attempt has
//! its own cancellation ID and usage record, independent of the merged result.
use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, hash_map::Entry};
use std::time::Duration;

use futures_util::{StreamExt, stream::FuturesUnordered};
use nekochat_search::{
    AuthMode, FetchRequest, FetchResponse, SearchRequest, SearchResponse, SearchSource, SearchUsage, public_url,
};
use nekochat_store::{SearchUsageRecord, new_id, now_ms};
use reqwest::Url;
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use crate::api::blocking;
use crate::search_groups::{EngineChoice, GroupMode, ResolvedGroup};
use crate::state::AppState;

#[derive(Default)]
pub(crate) struct Batch {
    pub sources: Vec<SearchSource>,
    pub origins: Vec<String>,
    pub summary: Option<String>,
    pub retrieved_at_ms: i64,
    pub attempts: Vec<Attempt>,
}

#[derive(Serialize)]
pub(crate) struct Attempt {
    pub service_id: String,
    pub status: String,
    pub count: usize,
}

#[derive(Debug)]
pub(crate) enum DispatchError {
    Cancelled,
    Failed(&'static str),
    Storage,
}

pub(crate) fn recoverable_search_error(code: &str) -> bool {
    matches!(
        code,
        "search_unavailable"
            | "engine_unavailable"
            | "engine_timeout"
            | "engine_rejected_request"
            | "engine_authentication_required"
            | "engine_scope_denied"
            | "engine_service_not_found"
            | "engine_request_conflict_or_cancelled"
            | "engine_request_too_large"
            | "engine_rate_limited"
            | "engine_request_failed"
            | "provider_timeout"
            | "provider_transport_failed"
            | "provider_rejected_request"
            | "provider_authentication_failed"
            | "provider_balance_insufficient"
            | "provider_access_denied"
            | "provider_resource_unavailable"
            | "provider_request_too_large"
            | "provider_rate_limited"
            | "provider_failed"
    )
}

// Do not drop this future on cancellation. Stop upstream work, then commit the
// attempt before reporting cancellation; never persist queries, URLs or errors.
async fn request<T>(
    state: &AppState,
    group: &ResolvedGroup,
    service_id: &str,
    request_id: &str,
    name: &'static str,
    cancel: &CancellationToken,
    operation: impl Future<Output = Result<T, &'static str>>,
    usage: impl FnOnce(&T) -> &SearchUsage,
) -> Result<T, DispatchError> {
    let outcome = tokio::select! {
        biased;
        () = cancel.cancelled() => Err(DispatchError::Cancelled),
        () = tokio::time::sleep(Duration::from_secs(group.spec.timeout_secs)), if !group.implicit => {
            Err(DispatchError::Failed("engine_timeout"))
        }
        result = operation => result.map_err(DispatchError::Failed),
    };
    if matches!(outcome, Err(DispatchError::Cancelled))
        || (!group.implicit && matches!(outcome, Err(DispatchError::Failed("engine_timeout"))))
    {
        let _ = tokio::time::timeout(Duration::from_secs(2), group.client.cancel(request_id)).await;
    }
    if let Err(DispatchError::Failed(cause)) = &outcome {
        tracing::warn!(request = %request_id, operation = name, cause = *cause, "search tool failed");
    }
    let status = match &outcome {
        Ok(_) => "complete",
        Err(DispatchError::Cancelled) => "cancelled",
        Err(_) => "error",
    };
    let record = SearchUsageRecord {
        id: request_id.into(),
        at_ms: now_ms(),
        service_id: service_id.into(),
        status: status.into(),
        usage: outcome
            .as_ref()
            .ok()
            .map(usage)
            .map(serde_json::to_value)
            .transpose()
            .map_err(|_| DispatchError::Storage)?,
    };
    let store = state.store.clone();
    blocking(move || store.insert_search_usage(&record))
        .await
        .map_err(|_| DispatchError::Storage)?;
    if cancel.is_cancelled() {
        return Err(DispatchError::Cancelled);
    }
    outcome
}

async fn search_engine(
    state: &AppState,
    group: &ResolvedGroup,
    choice: &EngineChoice,
    auth: AuthMode,
    query: &str,
    cancel: &CancellationToken,
) -> Result<SearchResponse, DispatchError> {
    let search = SearchRequest {
        request_id: new_id(),
        service_id: choice.service_id.clone(),
        query: query.into(),
        limit: choice.limit,
    };
    let operation = async {
        if auth == AuthMode::SharedChatgpt {
            let token = state
                .search
                .shared_access_token()
                .await
                .map_err(|_| "search_unavailable")?;
            group.client.search_with_account(&search, &token).await
        } else {
            group.client.search(&search).await
        }
        .map_err(|error| error.code())
    };
    let mut response = request(
        state,
        group,
        &search.service_id,
        &search.request_id,
        "web_search",
        cancel,
        operation,
        |r| &r.usage,
    )
    .await?;
    response.sources.truncate(choice.limit as usize);
    Ok(response)
}

pub(crate) async fn fetch(
    state: &AppState,
    group: &ResolvedGroup,
    service_id: &str,
    url: &str,
    cancel: &CancellationToken,
) -> Result<FetchResponse, DispatchError> {
    if cancel.is_cancelled() {
        return Err(DispatchError::Cancelled);
    }
    if !group
        .services
        .iter()
        .any(|service| service.id == service_id && service.supports_fetch)
    {
        return Err(DispatchError::Failed("engine_service_not_found"));
    }
    let mut authorized = source_url(url)?;
    let fetch = FetchRequest {
        request_id: new_id(),
        service_id: service_id.into(),
        url: url.into(),
    };
    let operation = async { group.client.fetch(&fetch).await.map_err(|error| error.code()) };
    let mut response = request(
        state,
        group,
        service_id,
        &fetch.request_id,
        "web_fetch",
        cancel,
        operation,
        |r| &r.usage,
    )
    .await?;
    // The static reader strips fragments before making the HTTP request. Only
    // that difference is permitted: a read cannot introduce a new source.
    let mut returned = source_url(&response.source.url)?;
    authorized.set_fragment(None);
    returned.set_fragment(None);
    if returned != authorized
        || response
            .source
            .content
            .as_deref()
            .is_none_or(|text| text.trim().is_empty())
    {
        return Err(DispatchError::Failed("invalid_engine_response"));
    }
    response.source.url = fetch.url;
    Ok(response)
}

pub(crate) async fn search(
    state: &AppState,
    group: &ResolvedGroup,
    query: &str,
    remaining: &mut u32,
    cancel: &CancellationToken,
) -> Result<Batch, DispatchError> {
    let spec = &group.spec;
    let mut batch = Batch::default();
    let mut merged = Merge::default();
    let mut first_failure = None;
    let mut fatal = None;
    let stop = cancel.child_token();
    let mut pending = FuturesUnordered::new();
    let mut choices = spec.engines.iter().enumerate();
    let width = if spec.mode == GroupMode::Parallel { 8 } else { 1 };
    loop {
        while pending.len() < width && *remaining > 0 && !stop.is_cancelled() {
            let Some((index, choice)) = choices.next() else { break };
            let Some(service) = group.services.iter().find(|s| s.id == choice.service_id) else {
                if spec.degrade {
                    continue;
                }
                fatal = Some(DispatchError::Failed("engine_unavailable"));
                stop.cancel();
                break;
            };
            *remaining -= 1;
            let work = search_engine(state, group, choice, service.auth_mode, query, &stop);
            pending.push(async move { (index, work.await) });
        }
        let Some((index, outcome)) = pending.next().await else {
            break;
        };
        // Even after a fatal error, drain every already-dispatched request so
        // siblings explicitly cancel upstream and save their individual usage.
        let choice = &spec.engines[index];
        let count = outcome.as_ref().map_or(0, |r| r.sources.len());
        let outcome = outcome.and_then(|response| merged.add(group, index, response, &mut batch));
        let status = match outcome {
            Ok(()) => "complete",
            Err(DispatchError::Failed(code)) if spec.degrade && recoverable_search_error(code) => {
                first_failure = Some(first_failure.map_or((index, code), |old| std::cmp::min(old, (index, code))));
                "error"
            }
            Err(error) => {
                if fatal.is_none() || matches!(error, DispatchError::Storage) {
                    fatal = Some(error);
                }
                stop.cancel();
                continue;
            }
        };
        batch.attempts.push(Attempt {
            service_id: choice.service_id.clone(),
            status: status.into(),
            count,
        });
        if spec.mode == GroupMode::Fallback && merged.hits.len() >= spec.max_results.min(3) as usize {
            break;
        }
    }
    if let Some(error) = fatal {
        return Err(error);
    }
    if cancel.is_cancelled() {
        return Err(DispatchError::Cancelled);
    }
    if !batch.attempts.iter().any(|attempt| attempt.status == "complete") {
        return Err(DispatchError::Failed(
            first_failure.map_or("engine_unavailable", |(_, code)| code),
        ));
    }
    batch
        .attempts
        .sort_unstable_by_key(|a| spec.engines.iter().position(|choice| choice.service_id == a.service_id));
    if !group.implicit {
        merged.finish(group, &mut batch);
    }
    Ok(batch)
}

fn source_url(raw: &str) -> Result<Url, DispatchError> {
    public_url(raw).map_err(|_| DispatchError::Failed("invalid_engine_response"))
}

// This key is for comparison only. Do not rewrite a provider's signed URL,
// discard ordinary query parameters, or combine one page's text with another.
fn document_key(mut url: Url) -> Url {
    url.set_fragment(None);
    if let Some(query) = url.query() {
        let tracking = |pair: &str| {
            let name = pair.split_once('=').map_or(pair, |(name, _)| name);
            name.get(..4).is_some_and(|s| s.eq_ignore_ascii_case("utm_"))
                || ["gclid", "fbclid", "msclkid"]
                    .iter()
                    .any(|id| name.eq_ignore_ascii_case(id))
        };
        if query.split('&').any(tracking) {
            let clean = query
                .split('&')
                .filter(|pair| !tracking(pair))
                .collect::<Vec<_>>()
                .join("&");
            url.set_query((!clean.is_empty()).then_some(clean.as_str()));
        }
    }
    url
}

struct Hit {
    source: SearchSource,
    engine: usize,
    rank: usize,
    // One bit per configured engine (at most eight), not one vote per URL variant.
    votes: u8,
}

#[derive(Default)]
struct Merge {
    hits: HashMap<Url, Hit>,
    summaries: BTreeMap<usize, String>,
}

impl Merge {
    fn add(
        &mut self,
        group: &ResolvedGroup,
        engine: usize,
        response: SearchResponse,
        batch: &mut Batch,
    ) -> Result<(), DispatchError> {
        if group.implicit {
            // Preserve legacy order, IDs and provider summary, even for zero results.
            for source in &response.sources {
                source_url(&source.url)?;
            }
            batch.origins = vec![group.spec.engines[engine].service_id.clone(); response.sources.len()];
            batch.sources = response.sources;
            batch.summary = response.summary;
            batch.retrieved_at_ms = response.retrieved_at_ms;
            return Ok(());
        }
        batch.retrieved_at_ms = batch.retrieved_at_ms.max(response.retrieved_at_ms);
        if let Some(summary) = response.summary {
            self.summaries.insert(engine, summary);
        }
        let vote = 1 << engine;
        for (rank, source) in response.sources.into_iter().enumerate() {
            let key = document_key(source_url(&source.url)?);
            match self.hits.entry(key) {
                Entry::Vacant(slot) => {
                    slot.insert(Hit {
                        source,
                        engine,
                        rank,
                        votes: vote,
                    });
                }
                Entry::Occupied(mut slot) => {
                    let hit = slot.get_mut();
                    hit.votes |= vote;
                    if (rank, engine) < (hit.rank, hit.engine) {
                        hit.source = source;
                        hit.rank = rank;
                        hit.engine = engine;
                    }
                }
            }
        }
        Ok(())
    }

    fn finish(self, group: &ResolvedGroup, batch: &mut Batch) {
        // Consensus first, then provider rank and configured order. Prefer the
        // best document from each host before repeating a host, without dropping
        // same-host results if there is room. Never depend on completion order.
        let mut ranked: Vec<_> = self.hits.into_iter().collect();
        ranked.sort_unstable_by_key(|(_, hit)| (Reverse(hit.votes.count_ones()), hit.rank, hit.engine));
        if group.spec.engines.len() > 1 {
            let mut depths = HashMap::new();
            for (url, hit) in &mut ranked {
                let depth = depths.entry(url.host_str().unwrap()).or_insert(0);
                hit.rank = *depth;
                *depth += 1;
            }
            ranked.sort_by_key(|(_, hit)| hit.rank);
        }
        let count = ranked.len().min(group.spec.max_results as usize);
        batch.sources.reserve(count);
        batch.origins.reserve(count);
        let mut included = 0u8;
        for (_, mut hit) in ranked.into_iter().take(count) {
            included |= hit.votes;
            hit.source.id = (batch.sources.len() + 1).to_string();
            batch.sources.push(hit.source);
            batch.origins.push(group.spec.engines[hit.engine].service_id.clone());
        }
        batch.summary = self
            .summaries
            .into_iter()
            .filter(|(engine, _)| included & (1u8 << *engine) != 0)
            .map(|(_, summary)| summary)
            .reduce(|mut text, next| {
                text.push_str("\n\n");
                text.push_str(&next);
                text
            });
    }
}

#[cfg(test)]
mod tests;
