//! Composition lives in the chat server, not in the engine's credential vault.
use std::collections::{BTreeMap, HashSet};

use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use nekochat_search::{ServiceKind, ServiceView, client::SearchClient};
use nekochat_store::{SettingKey, new_id};
use serde::{Deserialize, Serialize};

use crate::{
    api::{ApiError, JsonBody, blocking},
    chat::resolve_effort,
    search::{self, SearchLimits},
    state::AppState,
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum GroupMode {
    Parallel,
    Sequential,
    Fallback,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct EngineChoice {
    pub service_id: String,
    pub limit: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct HelperSpec {
    pub model_id: String,
    pub effort: Option<String>,
    pub threshold_tokens: u32,
    pub max_tokens: u32,
    pub prompt: String,
    pub fallback: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GroupSpec {
    pub name: String,
    pub enabled: bool,
    pub mode: GroupMode,
    pub engines: Vec<EngineChoice>,
    pub max_results: u32,
    pub search_budget: u32,
    pub fetch_budget: u32,
    pub timeout_secs: u64,
    pub degrade: bool,
    pub helper: Option<HelperSpec>,
}

#[derive(Serialize)]
pub(crate) struct GroupView {
    id: String,
    #[serde(flatten)]
    spec: GroupSpec,
    connected: bool,
    implicit: bool,
    bound_roles: usize,
}

pub(crate) struct ResolvedGroup {
    pub spec: GroupSpec,
    pub implicit: bool,
    pub client: SearchClient,
    pub services: Vec<ServiceView>,
}

type Groups = BTreeMap<String, GroupSpec>;

pub(crate) async fn saved(state: &AppState) -> Result<Groups, ApiError> {
    let store = state.store.clone();
    blocking(move || match store.get_setting(SettingKey::SearchGroups)? {
        None => Ok(Groups::new()),
        Some(raw) => Ok(serde_json::from_str(&raw)?),
    })
    .await
}

// Callers hold SearchBridge::mutations across read, reference checks and write.
async fn persist(state: &AppState, groups: Groups) -> Result<(), ApiError> {
    let store = state.store.clone();
    blocking(move || store.set_setting(SettingKey::SearchGroups, Some(&serde_json::to_string(&groups)?))).await
}

impl GroupSpec {
    // Previously the role referenced the engine UUID directly. Keep that UUID and the
    // original shared budget, even if an engine is added or temporarily unavailable.
    fn single(service: &ServiceView, limits: SearchLimits) -> Self {
        Self {
            name: service.name.clone(),
            enabled: service.enabled,
            mode: GroupMode::Sequential,
            engines: vec![EngineChoice {
                service_id: service.id.clone(),
                limit: limits.max_results,
            }],
            max_results: limits.max_results,
            search_budget: limits.max_calls_per_turn,
            fetch_budget: limits.max_calls_per_turn,
            timeout_secs: limits.timeout_secs,
            degrade: false,
            helper: None,
        }
    }

    fn connected(&self, services: &[ServiceView]) -> bool {
        let ready = |choice: &EngineChoice| {
            services
                .iter()
                .any(|s| s.id == choice.service_id && s.enabled && s.connected)
        };
        if self.degrade {
            self.engines.iter().any(ready)
        } else {
            self.engines.iter().all(ready)
        }
    }

    async fn validate(&mut self, state: &AppState, services: &[ServiceView]) -> Result<(), ApiError> {
        self.name = self.name.trim().to_owned();
        if self.name.is_empty() || self.name.chars().count() > 100 || self.name.chars().any(char::is_control) {
            return Err(ApiError::bad_request("请输入 1–100 个字符的组合名称"));
        }
        if !(1..=8).contains(&self.engines.len())
            || !(1..=50).contains(&self.max_results)
            || !(self.engines.len() as u32..=16).contains(&self.search_budget)
            || self.fetch_budget > 16
            || !(1..=120).contains(&self.timeout_secs)
        {
            return Err(ApiError::bad_request(
                "组合参数超出范围，搜索预算至少应覆盖每个引擎一次",
            ));
        }
        let mut ids = HashSet::new();
        for choice in &self.engines {
            let service = services
                .iter()
                .find(|s| s.id == choice.service_id)
                .ok_or_else(|| ApiError::bad_request("组合包含不存在的引擎"))?;
            let max = if service.kind == ServiceKind::Deepseek { 50 } else { 10 };
            if !ids.insert(&choice.service_id) || !(1..=max).contains(&choice.limit) {
                return Err(ApiError::bad_request(
                    "引擎不能重复，DeepSeek 每次 1–50 条，GPT 每次 1–10 条",
                ));
            }
        }
        if let Some(helper) = &self.helper {
            if helper.threshold_tokens > 64000
                || !(64..=8192).contains(&helper.max_tokens)
                || helper.prompt.chars().count() > 4000
            {
                return Err(ApiError::bad_request("摘要阈值、长度或提示词超出允许范围"));
            }
            let id = helper.model_id.clone();
            let store = state.store.clone();
            let model = blocking(move || store.get_model(&id))
                .await?
                .ok_or_else(|| ApiError::bad_request("辅助模型不在模型库中"))?;
            resolve_effort(&model.spec.reasoning, helper.effort.clone())?;
        }
        Ok(())
    }
}

async fn available(state: &AppState, id: &str) -> Result<Option<ResolvedGroup>, ApiError> {
    uuid::Uuid::parse_str(id).map_err(|_| ApiError::bad_request("搜索组合标识无效"))?;
    let (client, limits) = state.search.runtime()?;
    let mut services = state.search.catalog(&client).await?;
    let (spec, implicit) = if let Some(mut spec) = saved(state).await?.remove(id) {
        spec.timeout_secs = spec.timeout_secs.min(limits.timeout_secs);
        (spec, false)
    } else if let Some(engine) = services.iter().find(|s| s.id == id) {
        (GroupSpec::single(engine, limits), true)
    } else {
        return Ok(None);
    };
    if !spec.enabled || !spec.connected(&services) {
        return Ok(None);
    }
    services.retain(|s| s.enabled && s.connected && spec.engines.iter().any(|e| e.service_id == s.id));
    Ok(Some(ResolvedGroup {
        spec,
        implicit,
        client,
        services,
    }))
}

pub(crate) async fn resolve(state: &AppState, id: &str) -> Result<ResolvedGroup, ApiError> {
    available(state, id)
        .await?
        .ok_or_else(|| ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "角色绑定的搜索组合暂时不可用"))
}

pub(crate) async fn validate_binding(state: &AppState, id: &str) -> Result<(), ApiError> {
    available(state, id)
        .await?
        .map(|_| ())
        .ok_or_else(|| ApiError::bad_request("搜索组合不存在、未启用或未连接"))
}

async fn bindings(state: &AppState) -> Result<BTreeMap<String, usize>, ApiError> {
    let store = state.store.clone();
    blocking(move || {
        let mut counts = BTreeMap::new();
        for id in store
            .list_characters()?
            .into_iter()
            .filter_map(|c| c.spec.search_service_id)
        {
            *counts.entry(id).or_default() += 1;
        }
        Ok(counts)
    })
    .await
}

pub(crate) async fn list(State(state): State<AppState>) -> Result<Json<Vec<GroupView>>, ApiError> {
    let (_, limits) = state.search.runtime()?;
    let Json(services) = search::services(State(state.clone())).await?;
    let counts = bindings(&state).await?;
    let groups = saved(&state).await?;
    let explicit = groups.into_iter().map(|(id, spec)| (id, spec, false));
    let singles = services
        .iter()
        .map(|s| (s.id.clone(), GroupSpec::single(s, limits), true));
    Ok(Json(
        explicit
            .chain(singles)
            .map(|(id, spec, implicit)| GroupView {
                bound_roles: counts.get(&id).copied().unwrap_or_default(),
                connected: spec.connected(&services),
                id,
                spec,
                implicit,
            })
            .collect(),
    ))
}

async fn save(state: &AppState, id: Option<String>, mut spec: GroupSpec) -> Result<Json<GroupView>, ApiError> {
    let _guard = state.search.mutations.lock().await;
    let mut groups = saved(state).await?;
    let id = match id {
        Some(id) if groups.contains_key(&id) => id,
        Some(_) => return Err(ApiError::not_found()),
        None if groups.len() >= 128 => return Err(ApiError::bad_request("最多保存 128 个搜索组合")),
        None => new_id(),
    };
    let Json(services) = search::services(State(state.clone())).await?;
    spec.validate(state, &services).await?;
    let bound_roles = bindings(state).await?.get(&id).copied().unwrap_or_default();
    groups.insert(id.clone(), spec.clone());
    persist(state, groups).await?;
    Ok(Json(GroupView {
        id,
        connected: spec.connected(&services),
        spec,
        implicit: false,
        bound_roles,
    }))
}

pub(crate) async fn create(
    State(state): State<AppState>,
    JsonBody(spec): JsonBody<GroupSpec>,
) -> Result<(StatusCode, Json<GroupView>), ApiError> {
    Ok((StatusCode::CREATED, save(&state, None, spec).await?))
}

pub(crate) async fn update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    JsonBody(spec): JsonBody<GroupSpec>,
) -> Result<Json<GroupView>, ApiError> {
    save(&state, Some(id), spec).await
}

pub(crate) async fn delete(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let _guard = state.search.mutations.lock().await;
    let mut groups = saved(&state).await?;
    groups.remove(&id).ok_or_else(ApiError::not_found)?;
    let store = state.store.clone();
    if blocking(move || store.search_service_in_use(&id)).await? {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "搜索组合仍被角色使用，请先解除绑定",
        ));
    }
    persist(&state, groups).await?;
    Ok(StatusCode::NO_CONTENT)
}
