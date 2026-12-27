use super::*;
use axum::body::Body;
use tower::ServiceExt;

fn state_with(dir: &std::path::Path, token: Option<&str>) -> Arc<AppState> {
    let config = Config {
        host: "127.0.0.1".into(),
        port: 0,
        data_dir: dir.join("data"),
        workspace: dir.join("workspace"),
        skills_dir: dir.join("skills"),
        env_file: dir.join(".env"),
        sandbox_override: None,
        token: token.map(str::to_owned),
        cors_origin: None,
    };
    let settings = settings::Settings::default().patch(json!({"apiKey":"provider-secret"})).unwrap();
    AppState::new(config, settings, codex_arg0::Arg0DispatchPaths::default()).unwrap()
}

async fn body_json(response: Response) -> Value {
    serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap()
}

fn get_req(path: &str, token: Option<&str>) -> Request {
    let mut builder = axum::http::Request::builder().uri(path);
    if let Some(token) = token {
        builder = builder.header("Authorization", format!("Bearer {token}"));
    }
    builder.body(Body::empty()).unwrap()
}

fn json_req(method: &str, path: &str, body: Value) -> Request {
    axum::http::Request::builder()
        .method(method)
        .uri(path)
        .header("Authorization", "Bearer host-secret")
        .header("Content-Type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[test]
fn non_loopback_bind_requires_token() {
    let lookup = |pairs: &'static [(&'static str, &'static str)]| move |key: &str| pairs.iter().find(|(k, _)| *k == key).map(|(_, v)| v.to_string());
    assert!(Config::from_lookup(lookup(&[("HOST", "0.0.0.0")])).is_err());
    assert!(Config::from_lookup(lookup(&[("HOST", "0.0.0.0"), ("CHATENGINE_API_TOKEN", "t")])).is_ok());
    let local = Config::from_lookup(lookup(&[])).unwrap();
    assert_eq!((local.host.as_str(), local.port), ("127.0.0.1", 3003));
    assert!(Config::from_lookup(lookup(&[("CHATENGINE_CODEX_SANDBOX", "none")])).is_err());
}

#[tokio::test]
async fn health_is_public_and_other_routes_need_bearer() {
    let dir = tempfile::tempdir().unwrap();
    let app = router(state_with(dir.path(), Some("host-secret")));
    let health = app.clone().oneshot(get_req("/api/health", None)).await.unwrap();
    assert_eq!(health.status(), StatusCode::OK);
    let health = body_json(health).await;
    assert_eq!(health["implementation"], "codex");
    assert_eq!(health["engineReady"], false);
    for path in ["/api/settings", "/api/rpc", "/api/events", "/api/threads", "/api/server-requests"] {
        for token in [None, Some("wrong")] {
            let response = app.clone().oneshot(get_req(path, token)).await.unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{path}");
        }
    }
    let ok = app.clone().oneshot(get_req("/api/settings", Some("host-secret"))).await.unwrap();
    assert_eq!(ok.status(), StatusCode::OK);
}

#[tokio::test]
async fn cors_allows_console_origins_only() {
    let dir = tempfile::tempdir().unwrap();
    let app = router(state_with(dir.path(), None));
    let allowed = app
        .clone()
        .oneshot(axum::http::Request::builder().method("OPTIONS").uri("/api/chat").header("Origin", "http://localhost:5173").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(allowed.status(), StatusCode::NO_CONTENT);
    assert_eq!(allowed.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "http://localhost:5173");
    let denied = app
        .oneshot(axum::http::Request::builder().uri("/api/health").header("Origin", "http://evil.test").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn settings_masked_private_and_written_to_codex_config() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_with(dir.path(), Some("host-secret"));
    let app = router(state.clone());
    let current = body_json(app.clone().oneshot(get_req("/api/settings", Some("host-secret"))).await.unwrap()).await;
    assert_eq!(current["apiKey"], "");
    assert_eq!(current["apiKeySet"], true);
    assert!(!current.to_string().contains("provider-secret"));
    let invalid = app.clone().oneshot(json_req("PATCH", "/api/settings", json!({"approvalMode":"bogus"}))).await.unwrap();
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
    // A running chat blocks settings changes (they restart the runtime).
    state.active.lock().unwrap().insert("busy".into());
    let busy = app.clone().oneshot(json_req("PATCH", "/api/settings", json!({"model":"m2"}))).await.unwrap();
    assert_eq!(busy.status(), StatusCode::CONFLICT);
    state.active.lock().unwrap().clear();
    let config = std::fs::read_to_string(state.config.codex_home().join("config.toml")).unwrap();
    assert!(config.contains("model_provider = \"chatengine\""));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for file in [state.config.codex_home().join("config.toml")] {
            assert_eq!(std::fs::metadata(file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(std::fs::metadata(state.config.codex_home()).unwrap().permissions().mode() & 0o777, 0o700);
    }
}

#[tokio::test]
async fn request_validation() {
    let dir = tempfile::tempdir().unwrap();
    let app = router(state_with(dir.path(), Some("host-secret")));
    for body in [
        json!({}),
        json!({"prompt":" "}),
        json!({"prompt":"x","extra":1}),
        json!({"prompt":"x","sessionId":"nope"}),
        json!({"prompt":"x","options":{"sandbox":"none"}}),
        json!({"prompt":"x","options":{"images":["file:///etc/passwd"]}}),
        json!({"prompt":"x","skills":["bad name"]}),
    ] {
        let response = app.clone().oneshot(json_req("POST", "/api/chat", body.clone())).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{body}");
    }
    let missing = app.clone().oneshot(json_req("POST", "/api/interactions/00000000-0000-4000-8000-000000000000", json!({"answer":"Approve"}))).await.unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    let init = app.clone().oneshot(json_req("POST", "/api/rpc", json!({"method":"initialize","params":{}}))).await.unwrap();
    assert_eq!(init.status(), StatusCode::BAD_REQUEST);
    let both = app.oneshot(json_req("POST", "/api/server-requests/00000000-0000-4000-8000-000000000000", json!({"result":1,"error":{}}))).await.unwrap();
    assert_eq!(both.status(), StatusCode::BAD_REQUEST);
}

fn parse_frames(text: &str) -> Vec<Value> {
    text.split("\n\n")
        .filter_map(|block| {
            let data: String = block.lines().filter_map(|l| l.strip_prefix("data:")).map(str::trim_start).collect();
            serde_json::from_str(&data).ok()
        })
        .collect()
}

#[tokio::test]
async fn chat_without_runtime_streams_start_error_done() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_with(dir.path(), Some("host-secret"));
    let response = router(state.clone()).oneshot(json_req("POST", "/api/chat", json!({"prompt":"hi"}))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let text = String::from_utf8(to_bytes(response.into_body(), usize::MAX).await.unwrap().to_vec()).unwrap();
    let frames = parse_frames(&text);
    let types: Vec<&str> = frames.iter().map(|f| f["type"].as_str().unwrap()).collect();
    assert_eq!(types, ["start", "error", "done"]);
    assert_eq!(frames[1]["data"]["code"], "ENGINE_UNAVAILABLE");
    assert_eq!(frames[2]["data"]["status"], "failed");
    assert_eq!(frames.iter().map(|f| f["seq"].as_u64().unwrap()).collect::<Vec<_>>(), [1, 2, 3]);
    assert!(state.active.lock().unwrap().is_empty());
}

#[tokio::test]
async fn hub_routes_thread_traffic_and_parks_server_requests() {
    use codex_app_server_client::InProcessServerEvent;
    use codex_app_server_protocol::{ServerNotification, ServerRequest};
    let hub = runtime::Hub::default();
    let mut all = hub.events.subscribe();
    let mut thread = hub.subscribe_thread("t1");
    let notification: ServerNotification = serde_json::from_value(json!({"method":"item/agentMessage/delta","params":{"threadId":"t1","turnId":"u","itemId":"i","delta":"hi"}})).unwrap();
    hub.dispatch(1, InProcessServerEvent::ServerNotification(Box::new(notification)));
    let other: ServerNotification = serde_json::from_value(json!({"method":"item/agentMessage/delta","params":{"threadId":"t2","turnId":"u","itemId":"i","delta":"x"}})).unwrap();
    hub.dispatch(1, InProcessServerEvent::ServerNotification(Box::new(other)));
    let request: ServerRequest = serde_json::from_value(json!({"method":"item/tool/requestUserInput","id":7,"params":{"threadId":"t1","turnId":"u","itemId":"i","questions":[],"isBlocking":true,"autoResolutionMs":null}})).unwrap();
    hub.dispatch(1, InProcessServerEvent::ServerRequest(Box::new(request)));

    let runtime::HubEvent::Notification { method, params } = thread.recv().await.unwrap() else { panic!() };
    assert_eq!((method.as_str(), params["delta"].as_str()), ("item/agentMessage/delta", Some("hi")));
    let runtime::HubEvent::Request { id, method, .. } = thread.recv().await.unwrap() else { panic!("t2 traffic leaked or request missing") };
    assert_eq!(method, "item/tool/requestUserInput");
    let parked = hub.pending.lock().unwrap().get(&id).cloned().unwrap();
    assert_eq!(parked.request_id, json!(7));
    assert_eq!(parked.thread_id.as_deref(), Some("t1"));
    // /api/events sees everything, including the other thread.
    let kinds: Vec<String> = (0..3).map(|_| all.try_recv().unwrap()["type"].as_str().unwrap().to_owned()).collect();
    assert_eq!(kinds, ["notification", "notification", "serverRequest"]);
    // No runtime: resolving reports expiry rather than hanging.
    assert_eq!(hub.resolve(id, Ok(json!({}))).await, Err("INTERACTION_EXPIRED"));
}
