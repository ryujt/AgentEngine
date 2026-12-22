use super::*;

const MEMORY: &str = "OTHER_SESSION_MEMORY_FIXTURE";
const TEAM: &str = "OTHER_SESSION_MESSAGE_FIXTURE";
const TASK: &str = "OTHER_SESSION_TASK_FIXTURE";

async fn seed_platform(f: &Fixture) {
    let ctx = platform::ExecutionContext {
        session_id: "another-session".into(),
        mode: "yolo".into(),
        operator_approved: false,
        read_only: false,
        depth: 0,
        cancel: CancellationToken::new(),
        stop: None,
    };
    for (tool, args) in [
        (
            "save_memory",
            json!({"name":"topic","scope":"user","content":MEMORY}),
        ),
        ("send_message", json!({"recipient":"all","content":TEAM})),
        ("team_create", json!({"team_name":"fixture-team"})),
        (
            "task_create",
            json!({"team_name":"fixture-team","subject":TASK,"description":TASK}),
        ),
    ] {
        f.state
            .platform
            .execute(tool, &args, &ctx, Arc::new(|_| unreachable!()))
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn isolation_follows_child_workflow_image_and_continuation() {
    let f = fixture().await;
    seed_platform(&f).await;
    for isolated in [false, true] {
        f.observed.requests.lock().unwrap().clear();
        let mut opt = options(&f, "platform-context");
        opt["allowedTools"] = json!(["agent", "workflow", "read_file"]);
        if isolated {
            opt["isolatePlatformContext"] = json!(true);
        }
        opt["images"] = json!([{"mimeType":"image/png","data":STANDARD.encode(b"\x89PNG\r\n\x1a\nIMAGEMARKER")}]);
        let first = chat(&f, "CHILD_POLICY", opt.clone(), None).await;
        let done = &first.last().unwrap()["data"];
        assert_eq!(done["status"], "completed");
        let id = done["sessionId"].as_str().unwrap();
        let child: Value =
            serde_json::from_str(result_blocks(&first)[0]["content"].as_str().unwrap()).unwrap();
        if isolated {
            let response = api(
                &f,
                Method::POST,
                "/api/chat",
                Some(json!({"prompt":"resume child","sessionId":child["session_id"]})),
            )
            .await;
            assert_eq!(response.status(), StatusCode::CONFLICT);
            assert_eq!(
                response.json::<Value>().await.unwrap()["error"]["code"],
                "SESSION_PROFILE_MISMATCH"
            );
        }
        opt.as_object_mut().unwrap().remove("images");
        opt["isolatePlatformContext"] = json!(isolated);
        let continued = chat(&f, "DEEP_WORKFLOW_RECOVER", opt.clone(), Some(id)).await;
        assert_eq!(continued.last().unwrap()["data"]["status"], "completed");
        {
            let observed = f.observed.requests.lock().unwrap();
            for (prompt_text, rounds) in [
                ("CHILD_POLICY", 2),
                ("CHILD_TRY_NATIVE", 2),
                ("DEEP_WORKFLOW_RECOVER", 2),
                ("deep-child-complete", 2),
            ] {
                assert_eq!(
                    observed.iter().filter(|r| prompt(r) == prompt_text).count(),
                    rounds,
                    "{prompt_text}"
                );
            }
            for request in observed.iter() {
                let root =
                    ["CHILD_POLICY", "DEEP_WORKFLOW_RECOVER"].contains(&prompt(request).as_str());
                let messages = &request["messages"];
                assert_eq!(messages.to_string().contains("data:image/png"), root);
                assert!(
                    messages[0]["content"]
                        .as_str()
                        .unwrap()
                        .contains("Application persona platform-context")
                );
                for marker in [MEMORY, TEAM, TASK, "Worker identity:"] {
                    assert_eq!(messages.to_string().contains(marker), !isolated, "{marker}");
                }
            }
        }
        opt["isolatePlatformContext"] = json!(!isolated);
        let response = api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":"changed","sessionId":id,"options":opt})),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(
            response.json::<Value>().await.unwrap()["error"]["code"],
            "SESSION_PROFILE_MISMATCH"
        );
    }
}

#[tokio::test]
async fn isolated_profile_refuses_detached_job_creation_even_if_model_requests_it() {
    let f = fixture().await;
    let (url, provider) = serve(Router::new().route(
        "/v1/chat/completions",
        post(|Json(body): Json<Value>| async move {
            if body["messages"].as_array().unwrap().last().unwrap()["role"] == "tool" {
                return completion(&body, json!({"content":"finished"}));
            }
            let requested = prompt(&body);
            let tools = body["tools"].as_array().unwrap();
            let autofix = tools
                .iter()
                .find(|tool| tool["function"]["name"] == "autofix_pr")
                .unwrap();
            let commands = autofix["function"]["parameters"]["properties"]["command"]["enum"]
                .as_array()
                .unwrap();
            assert!(commands.iter().any(|cmd| cmd == "resume"));
            assert_eq!(
                commands.iter().any(|cmd| cmd == "schedule"),
                requested == "legacy-schema"
            );
            if requested == "legacy-schema" {
                return completion(&body, json!({"content":"finished"}));
            }
            let args = match requested.as_str() {
                "cron_create" => json!({"cron":"* * * * *","prompt":"later"}),
                "loop_wakeup" => json!({"delaySeconds":60,"prompt":"later"}),
                "autofix_pr" => json!({"command":"schedule","pr":1}),
                _ => unreachable!(),
            };
            completion(&body, json!({"tool_calls":[call(requested, args)]}))
        }),
    ))
    .await;
    let mut opt = options(&f, "isolated-jobs");
    opt["apiUrl"] = json!(format!("{url}/v1"));
    opt["allowedTools"] = json!(["cron_create", "loop_wakeup", "autofix_pr"]);
    let legacy = chat(&f, "legacy-schema", opt.clone(), None).await;
    assert_eq!(legacy.last().unwrap()["data"]["status"], "completed");
    opt["isolatePlatformContext"] = json!(true);
    for name in ["cron_create", "loop_wakeup", "autofix_pr"] {
        let events = chat(&f, name, opt.clone(), None).await;
        let init = events
            .iter()
            .find(|e| e["data"]["subtype"] == "init")
            .unwrap();
        assert_eq!(init["data"]["tools"], json!(["autofix_pr"]));
        let blocked = result_blocks(&events)[0];
        assert_eq!(blocked["is_error"], true);
        assert!(blocked["content"].as_str().unwrap().contains("denied"));
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    }
    assert!(
        f.state.platform.state_snapshot().unwrap()["jobs"]
            .as_object()
            .unwrap()
            .is_empty()
    );
    provider.abort();
}
