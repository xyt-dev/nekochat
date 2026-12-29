use super::*;
use crate::search_groups::{EngineChoice, GroupSpec};
use axum::{Json, Router, http::StatusCode, response::IntoResponse, routing::post};
use nekochat_search::{ServiceKind, ServiceView, client::SearchClient};
use nekochat_store::Store;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::sync::{Barrier, Notify};

struct Rig {
    state: AppState,
    group: ResolvedGroup,
    server: tokio::task::JoinHandle<()>,
    _dir: tempfile::TempDir,
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl Rig {
    async fn new(router: Router, mode: GroupMode, ids: &[&str]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let config = serde_json::from_value(json!({"data_dir":dir.path()})).unwrap();
        let state = AppState::new(config, Vec::new(), Store::open(&dir.path().join("state.db")).unwrap());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        let client = SearchClient::new(&base, "runtime", Duration::from_secs(5)).unwrap();
        let services = ids
            .iter()
            .rev()
            .map(|&id| ServiceView {
                id: id.into(),
                name: id.into(),
                kind: ServiceKind::Deepseek,
                enabled: true,
                auth_mode: AuthMode::ApiKey,
                model: None,
                has_api_key: true,
                connected: true,
                supports_fetch: true,
            })
            .collect();
        let engines = ids
            .iter()
            .map(|&id| EngineChoice {
                service_id: id.into(),
                limit: 3,
            })
            .collect();
        let spec = GroupSpec {
            name: "group".into(),
            enabled: true,
            mode,
            engines,
            max_results: 4,
            search_budget: 8,
            fetch_budget: 1,
            timeout_secs: 3,
            degrade: true,
            helper: None,
        };
        Self {
            state,
            group: ResolvedGroup {
                spec,
                implicit: false,
                client,
                services,
            },
            server,
            _dir: dir,
        }
    }

    async fn run(&self, remaining: &mut u32) -> Result<Batch, DispatchError> {
        search(
            &self.state,
            &self.group,
            "public query",
            remaining,
            &CancellationToken::new(),
        )
        .await
    }

    fn bills(&self) -> Vec<SearchUsageRecord> {
        self.state.store.list_search_usage(0, i64::MAX).unwrap()
    }
}

fn results(id: &str, urls: &[&str]) -> Json<Value> {
    let sources: Vec<_> = urls
        .iter()
        .enumerate()
        .map(|(i, url)| {
            json!({
                "id":format!("s{i}"),"title":format!("{id} {i}"),"url":url,"snippet":"private evidence"
            })
        })
        .collect();
    Json(
        json!({"query":"public query","sources":sources,"summary":null,"retrieved_at_ms":1,
        "usage":{"requests":1,"cached_in":0,"uncached_in":3,"output":0,"reasoning":0,
                 "cost":{"currency":"CNY","amount":0.005}}}),
    )
}

#[tokio::test]
async fn parallel_ranks_by_consensus_and_host_diversity_not_completion_order() {
    let gate = Arc::new(Barrier::new(2));
    let router = Router::new().route(
        "/v1/search",
        post(move |Json(r): Json<SearchRequest>| {
            let gate = gate.clone();
            async move {
                gate.wait().await;
                match r.service_id.as_str() {
                    "a" if r.limit == 3 => results(
                        "a",
                        &[
                            "https://a.org/p",
                            "https://a.org/shared?utm_source=x#top",
                            "https://a.org/other",
                        ],
                    ),
                    "b" if r.limit == 2 => results(
                        "b",
                        &[
                            "https://b.org/p",
                            "https://A.ORG:443/shared",
                            "https://ignored.org/extra",
                        ],
                    ),
                    _ => results("unexpected", &[]),
                }
            }
        }),
    );
    let mut rig = Rig::new(router, GroupMode::Parallel, &["a", "b"]).await;
    rig.group.spec.engines[1].limit = 2;
    let mut remaining = 3;
    let batch = rig.run(&mut remaining).await.unwrap();
    assert_eq!(remaining, 1);
    assert_eq!(
        batch.sources.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(),
        ["a 1", "b 0", "a 0", "a 2"]
    );
    assert_eq!(batch.sources[0].url, "https://a.org/shared?utm_source=x#top");
    assert_eq!(batch.origins, ["a", "b", "a", "a"]);
    assert_eq!(
        batch
            .attempts
            .iter()
            .map(|a| (a.service_id.as_str(), a.count))
            .collect::<Vec<_>>(),
        [("a", 3), ("b", 2)]
    );
    let bills = rig.bills();
    assert_eq!(bills.len(), 2);
    assert_ne!(bills[0].id, bills[1].id);
    assert!(
        bills
            .iter()
            .all(|b| b.status == "complete" && b.usage.as_ref().unwrap()["cost"]["amount"] == 0.005)
    );
    let stored = serde_json::to_string(&bills).unwrap();
    assert!(!stored.contains("public query") && !stored.contains("private evidence") && !stored.contains("a.org"));
}

#[tokio::test]
async fn fallback_counts_distinct_documents_and_stops_at_sufficiency() {
    let router = Router::new().route(
        "/v1/search",
        post(|Json(r): Json<SearchRequest>| async move {
            match r.service_id.as_str() {
                "a" => results(
                    "a",
                    &[
                        "https://example.org/p?id=1",
                        "https://example.org/p?id=1&utm_medium=x#title",
                    ],
                ),
                "b" => results("b", &["https://example.org/p?id=1#body", "https://example.org/p?id=2"]),
                "c" => results("c", &["https://third.org/p"]),
                _ => results("unneeded", &["https://unneeded.org/"]),
            }
        }),
    );
    let mut rig = Rig::new(router, GroupMode::Fallback, &["a", "b", "c", "d"]).await;
    let mut remaining = 4;
    let batch = rig.run(&mut remaining).await.unwrap();
    assert_eq!(remaining, 1);
    assert_eq!(
        batch.sources.iter().map(|s| s.url.as_str()).collect::<Vec<_>>(),
        [
            "https://example.org/p?id=1",
            "https://third.org/p",
            "https://example.org/p?id=2"
        ]
    );
    assert_eq!(rig.bills().len(), 3);
    rig.group.spec.max_results = 1;
    let mut remaining = 4;
    assert_eq!(rig.run(&mut remaining).await.unwrap().origins, ["a"]);
    assert_eq!(remaining, 3);
}

#[tokio::test]
async fn sequential_charges_only_connected_attempts_in_order_and_respects_strict_failure() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let seen = calls.clone();
    let router = Router::new().route(
        "/v1/search",
        post(move |Json(r): Json<SearchRequest>| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push(r.service_id.clone());
                if r.service_id == "bad" {
                    StatusCode::TOO_MANY_REQUESTS.into_response()
                } else {
                    results(&r.service_id, &["https://example.org/p"]).into_response()
                }
            }
        }),
    );
    let mut rig = Rig::new(router, GroupMode::Sequential, &["bad", "offline", "ok", "later"]).await;
    rig.group.services.retain(|s| s.id != "offline");
    let mut remaining = 2;
    let batch = rig.run(&mut remaining).await.unwrap();
    assert_eq!(remaining, 0);
    assert_eq!(batch.origins, ["ok"]);
    assert_eq!(*calls.lock().unwrap(), ["bad", "ok"]);
    let bills = rig.bills();
    assert_eq!(bills.len(), 2);
    assert!(
        bills
            .iter()
            .any(|r| r.service_id == "bad" && r.status == "error" && r.usage.is_none())
    );
    rig.group.spec.degrade = false;
    rig.group.spec.engines.remove(1);
    let mut remaining = 3;
    assert!(matches!(
        rig.run(&mut remaining).await,
        Err(DispatchError::Failed("engine_rate_limited"))
    ));
    assert_eq!(remaining, 2);
    assert_eq!(*calls.lock().unwrap(), ["bad", "ok", "bad"]);
}

#[tokio::test]
async fn malformed_or_private_sources_are_not_hidden_by_partial_success() {
    let router = Router::new().route(
        "/v1/search",
        post(|Json(r): Json<SearchRequest>| async move {
            match r.service_id.as_str() {
                "private" => results("bad", &["http://127.0.0.1/page"]).into_response(),
                "broken" => (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({"error":"invalid_provider_response"})),
                )
                    .into_response(),
                "disk" => (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({"error":"private_storage_unavailable"})),
                )
                    .into_response(),
                _ => results("good", &["https://example.org/"]).into_response(),
            }
        }),
    );
    for id in ["private", "broken", "disk"] {
        let rig = Rig::new(router.clone(), GroupMode::Sequential, &["ok", id, "later"]).await;
        let mut remaining = 3;
        assert!(
            matches!(rig.run(&mut remaining).await, Err(DispatchError::Failed(code)) if !recoverable_search_error(code))
        );
        assert_eq!(remaining, 1);
        assert_eq!(rig.bills().len(), 2);
    }
}

#[tokio::test]
async fn stopping_parallel_search_cancels_and_records_each_pending_request() {
    let gate = Arc::new(Barrier::new(3));
    let started = gate.clone();
    let cancelled = Arc::new(Mutex::new(Vec::new()));
    let seen = cancelled.clone();
    let router = Router::new()
        .route(
            "/v1/search",
            post(move || {
                let started = started.clone();
                async move {
                    started.wait().await;
                    std::future::pending::<StatusCode>().await
                }
            }),
        )
        .route(
            "/v1/cancel",
            post(move |Json(r): Json<Value>| {
                let seen = seen.clone();
                async move {
                    seen.lock().unwrap().push(r["request_id"].as_str().unwrap().to_owned());
                    StatusCode::NO_CONTENT
                }
            }),
        );
    let rig = Rig::new(router, GroupMode::Parallel, &["a", "b"]).await;
    let cancel = CancellationToken::new();
    let mut remaining = 3;
    let op = search(&rig.state, &rig.group, "public query", &mut remaining, &cancel);
    let (result, ()) = tokio::time::timeout(Duration::from_secs(4), async {
        tokio::join!(op, async {
            gate.wait().await;
            cancel.cancel();
        })
    })
    .await
    .unwrap();
    assert!(matches!(result, Err(DispatchError::Cancelled)));
    assert_eq!(remaining, 1);
    let bills = rig.bills();
    assert_eq!(bills.len(), 2);
    let ids = cancelled.lock().unwrap();
    assert_eq!(ids.len(), 2);
    assert!(
        bills
            .iter()
            .all(|bill| bill.status == "cancelled" && bill.usage.is_none() && ids.contains(&bill.id))
    );
}

#[tokio::test]
async fn fetch_checks_origin_rejects_url_substitution_and_cancels_on_timeout() {
    let cancelled = Arc::new(Notify::new());
    let seen = cancelled.clone();
    let router = Router::new()
        .route(
            "/v1/fetch",
            post(|Json(r): Json<FetchRequest>| async move {
                if r.service_id == "slow" {
                    std::future::pending::<()>().await;
                }
                let mut value = results("fetch", &["https://example.org/page"]).0;
                value["source"] = value["sources"][0].take();
                value["source"]["content"] = json!("actual page");
                Json(value)
            }),
        )
        .route(
            "/v1/cancel",
            post(move || {
                let seen = seen.clone();
                async move {
                    seen.notify_one();
                    StatusCode::NO_CONTENT
                }
            }),
        );
    let mut rig = Rig::new(router, GroupMode::Sequential, &["origin", "slow"]).await;
    rig.group.spec.timeout_secs = 1;
    let cancel = CancellationToken::new();
    let url = "https://example.org/page#part";
    assert!(fetch(&rig.state, &rig.group, "outside", url, &cancel).await.is_err());
    assert!(rig.bills().is_empty());
    let page = fetch(&rig.state, &rig.group, "origin", url, &cancel).await.unwrap();
    assert_eq!(page.source.url, url);
    assert_eq!(page.source.content.as_deref(), Some("actual page"));
    assert!(matches!(
        fetch(&rig.state, &rig.group, "origin", "https://different.org/page", &cancel).await,
        Err(DispatchError::Failed("invalid_engine_response"))
    ));
    assert!(matches!(
        fetch(&rig.state, &rig.group, "slow", url, &cancel).await,
        Err(DispatchError::Failed("engine_timeout"))
    ));
    tokio::time::timeout(Duration::from_secs(1), cancelled.notified())
        .await
        .unwrap();
    let bills = rig.bills();
    assert_eq!(bills.len(), 3);
    assert!(
        bills
            .iter()
            .any(|b| b.service_id == "slow" && b.status == "error" && b.usage.is_none())
    );
}
