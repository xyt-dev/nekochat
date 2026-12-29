//! Admin API: providers, listed models, characters and settings.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use nekochat_core::{ReasoningSpec, ReasoningStyle};
use nekochat_store::{Character, CharacterSpec, ListedModel, ModelSpec, SettingKey};
use serde::{Deserialize, Serialize};

use crate::api::{ApiError, JsonBody, blocking};
use crate::model_defaults::{self, ModelDefaults};
use crate::state::AppState;

#[derive(Serialize)]
pub struct UpstreamModel {
    upstream_id: String,
    listed_model_id: Option<String>,
    supported: bool,
    defaults: Option<ModelDefaults>,
    price_source: Option<String>,
    fetched_at_ms: i64,
}

pub async fn provider_models(
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<Json<Vec<UpstreamModel>>, ApiError> {
    if key == crate::codex::PROVIDER_KEY {
        let upstream = crate::codex::catalog(&state).await?;
        let store = state.store.clone();
        let listed: HashMap<String, String> = blocking(move || store.list_models())
            .await?
            .into_iter()
            .filter(|model| model.spec.provider == crate::codex::PROVIDER_KEY)
            .map(|model| (model.spec.upstream_id, model.id))
            .collect();
        return Ok(Json(
            upstream
                .into_iter()
                .map(|model| UpstreamModel {
                    listed_model_id: listed.get(&model.slug).cloned(),
                    supported: true,
                    defaults: Some(model.defaults()),
                    upstream_id: model.slug,
                    price_source: None,
                    fetched_at_ms: nekochat_store::now_ms(),
                })
                .collect(),
        ));
    }
    let provider = state.provider(&key).ok_or_else(ApiError::not_found)?;
    catalog_rows(&state, &provider).await.map(Json)
}

/// Discover a form draft without changing provider credentials or model configuration.
pub async fn discover_provider(
    State(state): State<AppState>,
    crate::providers::ProviderBody(body): crate::providers::ProviderBody,
) -> Result<Json<Vec<UpstreamModel>>, ApiError> {
    let provider = crate::providers::resolve_draft(&state, body)?;
    catalog_rows(&state, &provider).await.map(Json)
}

async fn catalog_rows(
    state: &AppState,
    provider: &nekochat_gateway::Provider,
) -> Result<Vec<UpstreamModel>, ApiError> {
    let upstream = nekochat_gateway::list_models(&state.http, provider)
        .await
        .map_err(|error| {
            let message = match error {
                nekochat_gateway::GatewayError::Http { status: 401 | 403, .. } => "获取模型列表失败：API Key 无效或没有权限",
                nekochat_gateway::GatewayError::Http { status: 404, .. } => "站点未提供此模型列表地址，请检查地址或手动上架模型",
                nekochat_gateway::GatewayError::Http { status: 429, .. } => "获取模型列表触发站点频率限制，请稍后重试",
                nekochat_gateway::GatewayError::Http { .. } => "获取模型列表失败：上游站点返回错误状态",
                nekochat_gateway::GatewayError::Protocol(_) => "站点模型列表格式无法识别，请手动上架模型",
                nekochat_gateway::GatewayError::Transport(_) => "无法连接模型列表地址或请求超时",
            };
            ApiError::new(StatusCode::BAD_GATEWAY, message)
        })?;
    let store = state.store.clone();
    let listed: HashMap<String, String> = blocking(move || store.list_models())
        .await?
        .into_iter()
        .filter(|model| model.spec.provider == provider.key)
        .map(|model| (model.spec.upstream_id, model.id))
        .collect();
    let fetched_at_ms = nekochat_store::now_ms();
    Ok(upstream.into_iter().map(|entry| UpstreamModel {
        listed_model_id: listed.get(&entry.id).cloned(),
        supported: model_defaults::supported(provider, &entry.id),
        defaults: Some(model_defaults::from_catalog(provider, &entry)),
        price_source: entry.price_source,
        fetched_at_ms,
        upstream_id: entry.id,
    }).collect())
}

pub async fn list_models(
    State(state): State<AppState>,
) -> Result<Json<Vec<ListedModel>>, ApiError> {
    let store = state.store.clone();
    Ok(Json(blocking(move || store.list_models()).await?))
}

async fn check_spec(state: &AppState, spec: &ModelSpec) -> Result<(), ApiError> {
    let provider = state
        .provider(&spec.provider)
        .ok_or_else(|| ApiError::bad_request("提供商不在配置中"))?;
    if spec.provider == crate::codex::PROVIDER_KEY {
        if spec.protocol != nekochat_core::Protocol::ChatgptResponses {
            return Err(ApiError::bad_request(
                "ChatGPT 订阅必须使用 ChatGPT Responses 协议",
            ));
        }
        let catalog = crate::codex::catalog(state).await?;
        let advertised = catalog
            .iter()
            .find(|model| model.slug == spec.upstream_id)
            .ok_or_else(|| ApiError::bad_request("此模型不在当前 ChatGPT 账号目录中"))?
            .defaults();
        if spec.vision && !advertised.vision
            || spec.reasoning.style != advertised.reasoning.style
            || spec
                .reasoning
                .levels
                .iter()
                .any(|effort| !advertised.reasoning.levels.contains(effort))
        {
            return Err(ApiError::bad_request(
                "模型能力或思考档位必须来自当前 ChatGPT 账号目录",
            ));
        }
        if spec.price.cached_in.is_some()
            || spec.price.uncached_in.is_some()
            || spec.price.output.is_some()
        {
            return Err(ApiError::bad_request(
                "ChatGPT 订阅费用未知，不能设置为 API token 单价",
            ));
        }
    } else if spec.protocol == nekochat_core::Protocol::ChatgptResponses {
        return Err(ApiError::bad_request(
            "ChatGPT Responses 仅用于官方订阅账号",
        ));
    }
    if !model_defaults::supported(&provider, &spec.upstream_id) {
        return Err(ApiError::bad_request("此模型需要尚未接入的上游协议"));
    }
    let native_protocol = if model_defaults::official_host(&provider.base_url, "opencode.ai") {
        Some(if spec.upstream_id.starts_with("gpt-") {
            nekochat_core::Protocol::Responses
        } else {
            nekochat_core::Protocol::ChatCompletions
        })
    } else if model_defaults::official_host(&provider.base_url, "api.deepseek.com") {
        Some(nekochat_core::Protocol::ChatCompletions)
    } else {
        None
    };
    if native_protocol.is_some_and(|protocol| protocol != spec.protocol) {
        return Err(ApiError::bad_request("所选协议与提供商的该模型端点不匹配"));
    }
    if matches!(
        spec.protocol,
        nekochat_core::Protocol::Responses | nekochat_core::Protocol::ChatgptResponses
    ) && spec.reasoning.style == ReasoningStyle::DeepSeek
    {
        return Err(ApiError::bad_request(
            "Responses 不支持 DeepSeek thinking 模式",
        ));
    }
    if spec.upstream_id.trim().is_empty() || spec.display_name.trim().is_empty() {
        return Err(ApiError::bad_request("模型ID和显示名称不能为空"));
    }
    if spec.context_window.is_some_and(|v| v <= 0) {
        return Err(ApiError::bad_request("上下文长度必须是正整数"));
    }
    if [
        &spec.price.cached_in,
        &spec.price.uncached_in,
        &spec.price.output,
    ]
    .into_iter()
    .flatten()
    .any(|v| !v.is_finite() || *v < 0.0)
    {
        return Err(ApiError::bad_request("价格必须是有限非负数或空值"));
    }
    check_reasoning(&spec.reasoning)
}

/// A model without reasoning has no levels; one with reasoning has distinct levels and a default
/// that is one of them (or none).
fn check_reasoning(r: &ReasoningSpec) -> Result<(), ApiError> {
    if r.style == ReasoningStyle::None {
        if !r.levels.is_empty() || r.default.is_some() {
            return Err(ApiError::bad_request("不支持思考的模型不能设置思考档位"));
        }
        return Ok(());
    }
    if r.levels.is_empty() {
        return Err(ApiError::bad_request("思考档位不能为空"));
    }
    if r.levels
        .iter()
        .enumerate()
        .any(|(i, l)| r.levels[..i].contains(l))
    {
        return Err(ApiError::bad_request("思考档位不能重复"));
    }
    if r.default.as_ref().is_some_and(|d| !r.levels.contains(d)) {
        return Err(ApiError::bad_request("默认思考档位不在档位列表里"));
    }
    Ok(())
}

pub async fn create_model(
    State(state): State<AppState>,
    JsonBody(spec): JsonBody<ModelSpec>,
) -> Result<(StatusCode, Json<ListedModel>), ApiError> {
    check_spec(&state, &spec).await?;
    let store = state.store.clone();
    let model = blocking(move || store.insert_model(&spec)).await?;
    Ok((StatusCode::CREATED, Json(model)))
}

pub async fn update_model(
    State(state): State<AppState>,
    Path(id): Path<String>,
    JsonBody(spec): JsonBody<ModelSpec>,
) -> Result<Json<ListedModel>, ApiError> {
    check_spec(&state, &spec).await?;
    let _guard = state.search.mutations.lock().await;
    for helper in crate::search_groups::saved(&state).await?.values().filter_map(|g| g.helper.as_ref()) {
        if helper.model_id == id && crate::chat::resolve_effort(&spec.reasoning, helper.effort.clone()).is_err() {
            return Err(ApiError::new(StatusCode::CONFLICT, "请先修改搜索组合中不兼容的辅助模型思考强度"));
        }
    }
    let store = state.store.clone();
    Ok(Json(
        blocking(move || store.update_model(&id, &spec)).await?,
    ))
}

pub async fn delete_model(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let _guard = state.search.mutations.lock().await;
    if crate::search_groups::saved(&state).await?.values().any(|g| g.helper.as_ref().is_some_and(|h| h.model_id == id)) {
        return Err(ApiError::new(StatusCode::CONFLICT, "该模型仍用于搜索摘要，请先修改搜索组合"));
    }
    let store = state.store.clone();
    blocking(move || store.delete_model(&id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_characters(
    State(state): State<AppState>,
) -> Result<Json<Vec<Character>>, ApiError> {
    let store = state.store.clone();
    Ok(Json(blocking(move || store.list_characters()).await?))
}

pub async fn create_character(
    State(state): State<AppState>,
    JsonBody(body): JsonBody<CharacterSpec>,
) -> Result<(StatusCode, Json<Character>), ApiError> {
    let _guard = state.search.mutations.lock().await;
    check_character(&state, &body).await?;
    if let Some(id) = &body.search_service_id {
        crate::search_groups::validate_binding(&state, id).await?;
    }
    let store = state.store.clone();
    let c = blocking(move || store.create_character(&body)).await?;
    Ok((StatusCode::CREATED, Json(c)))
}

pub async fn update_character(
    State(state): State<AppState>,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<CharacterSpec>,
) -> Result<Json<Character>, ApiError> {
    let _guard = state.search.mutations.lock().await;
    let store = state.store.clone();
    let existing_id = id.clone();
    let previous = blocking(move || store.get_character(&existing_id)).await?.ok_or_else(ApiError::not_found)?;
    check_character(&state, &body).await?;
    if body.search_service_id != previous.spec.search_service_id {
        if let Some(id) = &body.search_service_id {
            crate::search_groups::validate_binding(&state, id).await?;
        }
    }
    let store = state.store.clone();
    Ok(Json(
        blocking(move || store.update_character(&id, &body)).await?,
    ))
}

pub async fn delete_character(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let store = state.store.clone();
    blocking(move || store.delete_character(&id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn check_character(state: &AppState, body: &CharacterSpec) -> Result<(), ApiError> {
    if let Some(url) = &body.avatar {
        if !crate::accounts::avatar_url_allowed(state, url).await? {
            return Err(ApiError::bad_request("头像必须是存在的本站上传图片"));
        }
    }
    if body.name.trim().is_empty() || body.display_name.trim().is_empty() {
        return Err(ApiError::bad_request("内部名称和公开名称不能为空"));
    }
    if !["self", "neutral"].contains(&body.sticker_identity.as_str())
        || !["rare", "normal", "often"].contains(&body.sticker_frequency.as_str())
    {
        return Err(ApiError::bad_request("资源身份或频率无效"));
    }
    if body
        .resource_packs
        .iter()
        .any(|id| !state.resources.contains_pack(id))
    {
        return Err(ApiError::bad_request("资源包不存在"));
    }
    if let Some(background) = &body.background {
        if !background.opacity.is_finite()
            || !(0.0..=1.0).contains(&background.opacity)
            || !crate::assets::background_url_allowed(state, &background.url).await
        {
            return Err(ApiError::bad_request(
                "背景必须是存在的本站图片，透明度为 0..1",
            ));
        }
    }
    if let Some(id) = &body.model_id {
        let store = state.store.clone();
        let id = id.clone();
        let model = blocking(move || store.get_model(&id))
            .await?
            .ok_or_else(|| ApiError::bad_request("角色绑定模型未上架"))?;
        if state.provider(&model.spec.provider).is_none() {
            return Err(ApiError::bad_request("模型的提供商不在配置中"));
        }
        body.parameters
            .validate_for_protocol(&model.spec.protocol)
            .map_err(ApiError::bad_request)?;
        crate::chat::resolve_effort(&model.spec.reasoning, body.parameters.effort.clone())?;
    } else {
        body.parameters.validate().map_err(ApiError::bad_request)?;
        if body.parameters.effort.is_some() {
            return Err(ApiError::bad_request("设置思考参数前请先绑定模型"));
        }
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    #[serde(default)]
    default_character_id: Option<String>,
}

pub async fn get_settings(State(state): State<AppState>) -> Result<Json<Settings>, ApiError> {
    let store = state.store.clone();
    let settings = blocking(move || {
        Ok(Settings {
            default_character_id: store.get_setting(SettingKey::DefaultCharacter)?,
        })
    })
    .await?;
    Ok(Json(settings))
}

pub async fn put_settings(
    State(state): State<AppState>,
    JsonBody(body): JsonBody<Settings>,
) -> Result<Json<Settings>, ApiError> {
    let store = state.store.clone();
    let dangling = blocking(move || {
        let character_ok = match &body.default_character_id {
            Some(id) => store.get_character(id)?.is_some(),
            None => true,
        };
        if !character_ok {
            return Ok(Err(body));
        }
        store.set_setting(
            SettingKey::DefaultCharacter,
            body.default_character_id.as_deref(),
        )?;
        Ok(Ok(body))
    })
    .await?;
    match dangling {
        Ok(settings) => Ok(Json(settings)),
        Err(_) => Err(ApiError::bad_request("默认角色不存在")),
    }
}
