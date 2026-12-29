//! The admin tester runs the same metered pipeline and source numbering as a chat turn.
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use nekochat_search::SearchSource;
use serde::{Deserialize, Serialize};
use std::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::{
    api::{ApiError, JsonBody},
    generation::Generation,
    search_dispatch::{self, Attempt, Batch, DispatchError},
    search_groups::{self, ResolvedGroup},
    search_helper::{self, HelperError},
    state::AppState,
};

pub(crate) struct SourceRef {
    pub id: String,
    pub title: String,
    pub url: String,
    pub service_id: String,
}

#[derive(Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SummaryStatus {
    Off,
    Skipped,
    Complete,
    Fallback,
}

pub(crate) struct SearchRun {
    pub state: AppState,
    pub group: ResolvedGroup,
    pub remaining: u32,
    pub sources: Vec<SourceRef>,
}

impl SearchRun {
    pub fn new(state: AppState, group: ResolvedGroup) -> Self {
        Self {
            state,
            remaining: group.spec.search_budget,
            group,
            sources: Vec::new(),
        }
    }

    pub async fn lookup(
        &mut self,
        query: &str,
        cancel: &CancellationToken,
        generation: Option<&Generation>,
    ) -> Result<(Batch, SummaryStatus), DispatchError> {
        let mut batch = search_dispatch::search(&self.state, &self.group, query, &mut self.remaining, cancel).await?;
        // A rejected summary must not add unshown sources to the final bibliography.
        let mut added = Vec::new();
        for (source, origin) in batch.sources.iter_mut().zip(&batch.origins) {
            assign_source(&self.sources, &mut added, source, origin)?;
        }
        let status = if let Some(helper) = &self.group.spec.helper {
            match search_helper::summarize(
                &self.state,
                helper,
                query,
                &batch.sources,
                batch.summary.as_deref(),
                self.group.spec.timeout_secs,
                cancel,
                generation,
            )
            .await
            {
                Ok(Some(text)) => {
                    batch.summary = Some(text);
                    SummaryStatus::Complete
                }
                Ok(None) => SummaryStatus::Skipped,
                Err(HelperError::Failed) if helper.fallback => {
                    batch.summary = None;
                    SummaryStatus::Fallback
                }
                Err(HelperError::Failed) => return Err(DispatchError::Failed("search_unavailable")),
                Err(HelperError::Cancelled) => return Err(DispatchError::Cancelled),
                Err(HelperError::Storage) => return Err(DispatchError::Storage),
            }
        } else {
            SummaryStatus::Off
        };
        self.sources.extend(added);
        Ok((batch, status))
    }
}

pub(crate) fn assign_source(
    known: &[SourceRef],
    added: &mut Vec<SourceRef>,
    source: &mut SearchSource,
    origin: &str,
) -> Result<(), DispatchError> {
    let invalid = || DispatchError::Failed("unsafe_source");
    let url = reqwest::Url::parse(&source.url).map_err(|_| invalid())?;
    nekochat_search::public_url(url.as_str()).map_err(|_| invalid())?;
    source.url = url.into();
    source.title.truncate(source.title.floor_char_boundary(512));
    if let Some(existing) = known.iter().chain(added.iter()).find(|entry| entry.url == source.url) {
        source.id.clone_from(&existing.id);
    } else {
        source.id = (known.len() + added.len() + 1).to_string();
        added.push(SourceRef {
            id: source.id.clone(),
            title: source.title.clone(),
            url: source.url.clone(),
            service_id: origin.to_owned(),
        });
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TestQuery {
    query: String,
}

#[derive(Serialize)]
pub(crate) struct TestResult {
    sources: Vec<SearchSource>,
    summary: Option<String>,
    attempts: Vec<Attempt>,
    helper_status: SummaryStatus,
    elapsed_ms: u64,
}

pub(crate) async fn test_group(
    State(state): State<AppState>,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<TestQuery>,
) -> Result<Json<TestResult>, ApiError> {
    let query = body.query.trim();
    if query.is_empty() || query.chars().count() > 128 {
        return Err(ApiError::bad_request("请输入 1–128 个字符的搜索词"));
    }
    let mut run = SearchRun::new(state.clone(), search_groups::resolve(&state, &id).await?);
    let start = Instant::now();
    // Dropping the HTTP request must cancel outstanding calls without losing their usage.
    let cancel = CancellationToken::new();
    let _cancel_on_disconnect = cancel.clone().drop_guard();
    let (batch, helper_status) = tokio::spawn(async move { run.lookup(body.query.trim(), &cancel, None).await })
        .await
        .map_err(|_| ApiError::internal())?
        .map_err(|error| match error {
            DispatchError::Storage => ApiError::internal(),
            DispatchError::Cancelled => ApiError::new(StatusCode::CONFLICT, "搜索已停止"),
            DispatchError::Failed(_) => {
                ApiError::new(StatusCode::BAD_GATEWAY, "搜索组合执行失败，请核对引擎、辅助模型和用量")
            }
        })?;
    Ok(Json(TestResult {
        sources: batch.sources,
        summary: batch.summary,
        attempts: batch.attempts,
        helper_status,
        elapsed_ms: start.elapsed().as_millis() as u64,
    }))
}
