mod common;

use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
use common::{PROVIDER_KEY, TestCfg, spawn_app};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

const A: &str = "0196f817-1eb0-7000-8000-000000000001";
const B: &str = "0196f817-1eb0-7000-8000-000000000002";
#[derive(Default)]
struct Calls {
    models: Mutex<Vec<Value>>,
    engines: Mutex<Vec<Value>>,
    reads: Mutex<Vec<Value>>,
}

async fn catalog(headers: HeaderMap) -> Json<Value> {
    assert!(matches!(
        headers["authorization"].to_str().unwrap(),
        "Bearer runtime" | "Bearer admin"
    ));
    Json(Value::Array(
        [A, B]
            .into_iter()
            .map(|id| {
                json!({"id":id,"name":id,"kind":"deepseek","enabled":true,
        "auth_mode":"api_key","model":null,"has_api_key":true,"connected":true,"supports_fetch":true})
            })
            .collect(),
    ))
}
fn source(page: &str) -> Value {
    json!({"id":"opaque","url":format!("https://example.org/{page}"),"title":page,"snippet":"public snippet","content":"ORIGINAL PAGE BODY"})
}
async fn search(State(c): State<Arc<Calls>>, Json(body): Json<Value>) -> Json<Value> {
    let first = body["service_id"] == A;
    let query = body["query"].clone();
    c.engines.lock().unwrap().push(body);
    let sources = if first {
        vec![source("both")]
    } else {
        vec![source("both"), source("second")]
    };
    Json(
        json!({"query":query,"sources":sources,"retrieved_at_ms":1,"usage":{"requests":1,"cached_in":0,"uncached_in":0,"output":0,"reasoning":0}}),
    )
}
async fn fetch(State(c): State<Arc<Calls>>, Json(body): Json<Value>) -> Json<Value> {
    c.reads.lock().unwrap().push(body);
    Json(
        json!({"source":source("second"),"retrieved_at_ms":2,"usage":{"requests":1,"cached_in":0,"uncached_in":0,"output":0,"reasoning":0}}),
    )
}
async fn model(State(c): State<Arc<Calls>>, Json(body): Json<Value>) -> ([(String, String); 1], String) {
    let mut calls = c.models.lock().unwrap();
    let index = calls.len();
    calls.push(body);
    let tool = |name: &str, args: Value| json!({"tool_calls":[{"index":0,"id":format!("call{index}"),"type":"function","function":{"name":name,"arguments":args.to_string()}}]});
    let delta = match index {
        0 => tool("web_search", json!({"query":"public records"})),
        1 => json!({"content":"compact evidence [2]"}),
        2 => tool("web_fetch", json!({"source_id":"2"})),
        3 => json!({"content":"verified [2]"}),
        _ => json!({"content":""}),
    };
    let event = json!({"choices":[{"delta":delta}]});
    (
        [("content-type".into(), "text/event-stream".into())],
        format!(
            "data: {event}\n\ndata: {{\"choices\":[],\"usage\":{{\"prompt_tokens\":50,\"completion_tokens\":8}}}}\n\ndata: [DONE]\n\n"
        ),
    )
}

#[tokio::test]
async fn combined_search_compresses_before_chat_and_reads_from_the_originating_engine() {
    let calls = Arc::new(Calls::default());
    let router = Router::new()
        .route("/chat/completions", post(model))
        .route("/v1/services", get(catalog))
        .route("/v1/admin/services", get(catalog))
        .route("/v1/search", post(search))
        .route("/v1/fetch", post(fetch))
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let app = spawn_app(TestCfg {
        upstream: Some(base.clone()),
        admin_password: Some("admin".into()),
        ..Default::default()
    })
    .await;
    let endpoint = app.url("/api/admin/search/groups");
    assert_eq!(app.client.get(&endpoint).send().await.unwrap().status(), 401);
    app.login_admin("admin").await;
    app.client
        .put(app.url("/api/admin/search/connection"))
        .json(&json!({"enabled":true,"base_url":base,"access_token":"runtime","admin_token":"admin"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let add_model = |id: &str| {
        app.store.insert_model(&serde_json::from_value(json!({"provider":PROVIDER_KEY,"upstream_id":id,"display_name":id,"sort":0,"protocol":"chat_completions","reasoning":{"style":"none","levels":[],"default":null},"vision":false,"context_window":32000,"price":{"cached_in":1.0,"uncached_in":2.0,"output":3.0}})).unwrap()).unwrap()
    };
    let chat = add_model("main-model");
    let helper = add_model("helper-model");
    let mut spec = json!({"name":"research","enabled":true,"mode":"parallel","engines":[{"service_id":A,"limit":20},{"service_id":B,"limit":4}],"max_results":12,"search_budget":2,"fetch_budget":1,"timeout_secs":15,"degrade":true,"helper":{"model_id":helper.id,"effort":null,"threshold_tokens":0,"max_tokens":500,"prompt":"focus on evidence","fallback":false}});
    for invalid in [
        json!([{"service_id":A,"limit":1},{"service_id":A,"limit":2}]),
        json!([{"service_id":A,"limit":51}]),
        json!([]),
    ] {
        let mut bad = spec.clone();
        bad["engines"] = invalid;
        assert_eq!(
            app.client.post(&endpoint).json(&bad).send().await.unwrap().status(),
            400
        );
    }
    let group: Value = app
        .client
        .post(&endpoint)
        .json(&spec)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = group["id"].as_str().unwrap();
    let role = app.store.create_character(&serde_json::from_value(json!({"name":"research","display_name":"Research","model_id":chat.id,"system_prompt":"PRIVATE PERSONA","search_service_id":id})).unwrap()).unwrap();
    let conv = app
        .store
        .create_owned_conversation(&app.user_id, Some(&role.id))
        .unwrap();
    for path in [
        format!("/api/admin/search/groups/{id}"),
        format!("/api/admin/search/services/{A}"),
        format!("/api/admin/models/{}", helper.id),
    ] {
        assert_eq!(
            app.client.delete(app.url(&path)).send().await.unwrap().status(),
            409,
            "{path}"
        );
    }
    let events = app
        .client
        .post(app.url(&format!("/api/conversations/{}/turns", conv.id)))
        .json(&json!({"action":"send","content":"PRIVATE TEXT","character_id":role.id}))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(events.contains("event: done"), "{events}");
    for phase in ["searching", "summarizing", "reading", "synthesizing"] {
        assert!(events.contains(&format!("\"phase\":\"{phase}\"")), "{events}");
    }
    assert!(!events.contains("helper-model") && !events.contains(B));
    {
        let requests = calls.models.lock().unwrap();
        assert_eq!(requests.len(), 4);
        assert_eq!(requests[1]["model"], "helper-model");
        assert!(requests[1].get("tools").is_none());
        let helper_input = requests[1]["messages"].to_string();
        assert!(!helper_input.contains("PRIVATE") && helper_input.contains("ORIGINAL PAGE BODY"));
        let context = requests[2]["messages"].to_string();
        assert!(context.contains("compact evidence") && !context.contains("ORIGINAL PAGE BODY"));
        assert!(requests[3]["messages"].to_string().contains("ORIGINAL PAGE BODY"));
        assert!(requests[3].get("tools").is_none());
        let reads = calls.reads.lock().unwrap();
        assert_eq!(reads[0]["service_id"], B);
        assert_eq!(reads[0]["url"], "https://example.org/second");
    }
    let usage = app.store.list_search_usage(0, i64::MAX).unwrap();
    assert_eq!(usage.len(), 4);
    assert!(
        usage
            .iter()
            .any(|r| r.service_id == format!("helper:{}", helper.id) && r.usage.as_ref().unwrap()["output"] == 8)
    );
    let reply = app.store.nodes(&conv.id).unwrap().pop().unwrap().content;
    assert_eq!(reply.matches("https://example.org/both").count(), 1);
    let groups: Vec<Value> = app
        .client
        .get(&endpoint)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(groups.iter().find(|g| g["id"] == id).unwrap()["bound_roles"], 1);
    assert!(
        groups
            .iter()
            .any(|g| g["id"] == A && g["implicit"] == true && g["helper"].is_null())
    );
    let test_url = format!("{endpoint}/{id}/test");
    let question = json!({"query":"public records"});
    let failed = app.client.post(&test_url).json(&question).send().await.unwrap();
    assert_eq!(failed.status(), 502);
    spec["helper"]["fallback"] = json!(true);
    app.client
        .put(format!("{endpoint}/{id}"))
        .json(&spec)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let fallback: Value = app
        .client
        .post(&test_url)
        .json(&question)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(fallback["helper_status"], "fallback");
    assert_eq!(fallback["sources"][1]["content"], "ORIGINAL PAGE BODY");
    assert!(fallback["summary"].is_null());
    spec["helper"] = Value::Null;
    spec["mode"] = json!("fallback");
    spec["max_results"] = json!(1);
    app.client
        .put(format!("{endpoint}/{id}"))
        .json(&spec)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let test: Value = app
        .client
        .post(format!("{endpoint}/{id}/test"))
        .json(&json!({"query":"public records"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(test["attempts"].as_array().unwrap().len(), 1);
    assert_eq!(test["helper_status"], "off");
    assert_eq!(calls.engines.lock().unwrap().len(), 7);
    server.abort();
}
