use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

fn fixture() -> (tempfile::TempDir, NativePlatform, ExecutionContext) {
    let temp = tempfile::tempdir().unwrap();
    let platform =
        NativePlatform::new(temp.path().join("data"), temp.path().join("workspace")).unwrap();
    let context = ExecutionContext {
        session_id: "test-session".into(),
        mode: "yolo".into(),
        operator_approved: false,
        read_only: false,
        depth: 0,
        cancel: CancellationToken::new(),
        stop: None,
    };
    (temp, platform, context)
}
fn echo() -> AgentRunner {
    Arc::new(|request| Box::pin(async move { Ok(json!(request.prompt)) }))
}

#[tokio::test]
async fn memory_goal_and_operator_decisions_persist_without_implied_approval() {
    let (temp, platform, mut context) = fixture();
    let memory = json!({"name":"testing","content":"Use targeted checks","scope":"team","type":"feedback","category":"testing_standard"});
    platform
        .execute("save_memory", &memory, &context, echo())
        .await
        .unwrap();
    assert!(
        platform
            .execute(
                "save_memory",
                &json!({"name":"private","content":"Profile","scope":"team","type":"user"}),
                &context,
                echo()
            )
            .await
            .is_err()
    );
    let proposed = platform
        .execute(
            "propose_goal",
            &json!({"objective":"Make the named check pass"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(proposed["interaction_required"], true);
    assert!(
        platform
            .execute("get_goal", &json!({}), &context, echo())
            .await
            .unwrap()
            .is_null()
    );
    context.operator_approved = true;
    platform
        .execute(
            "propose_goal",
            &json!({"objective":"Make the named check pass"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert!(
        platform
            .execute(
                "update_goal",
                &json!({"status":"complete"}),
                &context,
                echo()
            )
            .await
            .is_err()
    );
    let restarted =
        NativePlatform::new(temp.path().join("data"), temp.path().join("workspace")).unwrap();
    let result = restarted
        .execute(
            "search_memory",
            &json!({"query":"targeted"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(result.as_array().unwrap().len(), 1);
    assert_eq!(
        restarted
            .execute("get_goal", &json!({}), &context, echo())
            .await
            .unwrap()["status"],
        "active"
    );
}

#[tokio::test]
async fn failed_workflow_dispatch_is_retried_instead_of_cached_on_resume() {
    let (_temp, platform, context) = fixture();
    let count = Arc::new(AtomicUsize::new(0));
    let observed = count.clone();
    let runner: AgentRunner = Arc::new(move |_| {
        let count = observed.clone();
        Box::pin(async move {
            if count.fetch_add(1, Ordering::SeqCst) == 0 {
                Err("temporary child failure".into())
            } else {
                Ok(json!("recovered"))
            }
        })
    });
    let first = platform
        .execute(
            "workflow",
            &json!({"script":"return await agent('retry me');"}),
            &context,
            runner.clone(),
        )
        .await
        .unwrap();
    assert!(first["result"].is_null());
    let second = platform
        .execute(
            "workflow",
            &json!({"resumeFromRunId":first["runId"]}),
            &context,
            runner,
        )
        .await
        .unwrap();
    assert_eq!(second["result"], "recovered");
    assert_eq!(count.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn saved_native_nested_resume_updates_postprocessing_without_rebilling_and_refuses_uncertain_calls()
 {
    let (_temp, platform, context) = fixture();
    let directory = platform.workspace().join(".chatengine/workflows");
    fs::create_dir_all(&directory).unwrap();
    fs::write(
        directory.join("child.js"),
        "return (await agent('child')) + ':before';",
    )
    .unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let runner: AgentRunner = Arc::new(move |_| {
        let calls = seen.clone();
        Box::pin(async move {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(
                json!({"value":"value","_chatengine_usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5}}),
            )
        })
    });
    let first = platform
        .execute(
            "workflow",
            &json!({"script":"return await workflow('child');"}),
            &context,
            runner.clone(),
        )
        .await
        .unwrap();
    assert_eq!(first["result"], "value:before");
    fs::write(
        directory.join("child.js"),
        "const value=await agent('child');return value+':after';",
    )
    .unwrap();
    let next = platform
        .execute(
            "workflow",
            &json!({"script":"return await workflow('child');","resumeFromRunId":first["runId"]}),
            &context,
            runner.clone(),
        )
        .await
        .unwrap();
    assert_eq!(next["result"], "value:after");
    assert_eq!(first["spent"], 5);
    assert_eq!(next["spent"], 5);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let journal = PathBuf::from(next["journalPath"].as_str().unwrap());
    let mut record: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    record["entries"][0]["result"] = json!({"state":"pending"});
    atomic_json(&journal, &record).unwrap();
    assert!(platform.execute("workflow",&json!({"script":"return await workflow('child');","resumeFromRunId":next["runId"]}),&context,runner).await.is_err());
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn native_commands_clear_environment_and_reap_background_process_groups() {
    let (_temp, platform, context) = fixture();
    let environment = command(platform.workspace(), "/usr/bin/env", &[], &context.cancel)
        .await
        .unwrap();
    for line in environment.lines() {
        let key = line.split_once('=').unwrap().0;
        assert!(
            [
                "PATH",
                "HOME",
                "USER",
                "LOGNAME",
                "TMPDIR",
                "TMP",
                "TEMP",
                "LANG",
                "LC_ALL",
                "LC_CTYPE",
                "SYSTEMROOT"
            ]
            .contains(&key)
        );
    }
    let output = tokio::time::timeout(
        Duration::from_secs(2),
        command(
            platform.workspace(),
            "/bin/sh",
            &["-c".into(), "sleep 30 & echo native-child".into()],
            &context.cancel,
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(output.contains("native-child"));
}

#[tokio::test]
async fn agent_contract_enforces_depth_scope_and_schema_before_dispatch() {
    let (temp, platform, mut context) = fixture();
    let count = Arc::new(AtomicUsize::new(0));
    let observed = count.clone();
    let runner: AgentRunner = Arc::new(move |request| {
        let count = observed.clone();
        Box::pin(async move {
            assert!(request.read_only);
            assert_eq!(request.depth, 1);
            count.fetch_add(1, Ordering::SeqCst);
            Ok(json!({"ok":true}))
        })
    });
    platform.execute("agent",&json!({"prompt":"Inspect","schema":{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"],"additionalProperties":false}}),&context,runner.clone()).await.unwrap();
    assert_eq!(count.load(Ordering::SeqCst), 1);
    context.depth = 2;
    assert!(
        platform
            .execute(
                "agent",
                &json!({"prompt":"Inspect"}),
                &context,
                runner.clone()
            )
            .await
            .is_err()
    );
    context.depth = 0;
    assert!(
        platform
            .execute(
                "agent",
                &json!({"prompt":"Inspect","working_dir":temp.path()}),
                &context,
                runner.clone()
            )
            .await
            .is_err()
    );
    assert!(
        platform
            .execute(
                "agent",
                &json!({"prompt":"Inspect","schema":{"oneOf":[]}}),
                &context,
                runner.clone()
            )
            .await
            .is_err()
    );
    context.read_only = true;
    assert!(
        platform
            .execute("agent", &json!({"prompt":"Inspect"}), &context, runner)
            .await
            .is_err()
    );
    assert_eq!(count.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn empty_optional_agent_names_are_treated_as_omitted() {
    let (_temp, platform, context) = fixture();
    let names = Arc::new(Mutex::new(Vec::new()));
    let seen = names.clone();
    let runner: AgentRunner = Arc::new(move |request| {
        seen.lock()
            .unwrap()
            .push((request.team_name.clone(), request.agent_name.clone()));
        Box::pin(async move { Ok(json!(request.prompt)) })
    });
    // A model that fills in every optional argument sends "" for the ones it does not use.
    for arguments in [
        json!({"prompt":"Inspect","team_name":"","name":"billing-agent"}),
        json!({"prompt":"Inspect","team_name":"","name":""}),
    ] {
        assert_eq!(
            platform
                .execute("agent", &arguments, &context, runner.clone())
                .await,
            Ok(json!("Inspect")),
            "{arguments}"
        );
    }
    let names = names.lock().unwrap().clone();
    assert_eq!(names[0], (None, "billing-agent".to_owned()));
    assert_eq!(names[1].0, None);
    assert!(Uuid::parse_str(&names[1].1).is_ok(), "{}", names[1].1);
    // A team name that cannot be used is reported against its own argument, not `name`.
    let error = platform
        .execute(
            "agent",
            &json!({"prompt":"Inspect","team_name":"bad team","name":"billing-agent"}),
            &context,
            runner,
        )
        .await
        .unwrap_err();
    assert_eq!(
        error,
        "team_name must contain 1–64 letters, digits, underscores or hyphens."
    );
    assert_eq!(names.len(), 2);
}

#[tokio::test]
async fn embedded_workflow_has_real_parallel_callbacks_pipeline_and_resume() {
    let (_temp, platform, context) = fixture();
    let count = Arc::new(AtomicUsize::new(0));
    let active = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let (seen, live, max) = (count.clone(), active.clone(), peak.clone());
    let runner: AgentRunner = Arc::new(move |request| {
        let (count, active, peak) = (seen.clone(), live.clone(), max.clone());
        Box::pin(async move {
            count.fetch_add(1, Ordering::SeqCst);
            let n = active.fetch_add(1, Ordering::SeqCst) + 1;
            peak.fetch_max(n, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(15)).await;
            active.fetch_sub(1, Ordering::SeqCst);
            Ok(
                json!({"value":request.prompt,"_chatengine_usage":{"input_tokens":3,"output_tokens":4,"total_tokens":7}}),
            )
        })
    });
    let script = "export const meta = {name:'Native', phases:[{title:'Inspect'}]}; phase('Inspect'); const values=await pipeline(args, async item=>agent('item '+item), (value,item)=>({value,item})); return values;";
    let first = platform
        .execute(
            "workflow",
            &json!({"script":script,"args":[1,2,3]}),
            &context,
            runner.clone(),
        )
        .await
        .unwrap();
    assert_eq!(first["runtime"], "embedded-quickjs");
    assert_eq!(first["result"][1]["value"], "item 2");
    assert!(peak.load(Ordering::SeqCst) >= 2);
    assert_eq!(first["spent"], 21);
    let second = platform
        .execute(
            "workflow",
            &json!({"script":script,"args":[1,2,3],"resumeFromRunId":first["runId"]}),
            &context,
            runner,
        )
        .await
        .unwrap();
    assert_eq!(second["result"], first["result"]);
    assert_eq!(second["spent"], 21);
    assert_eq!(second["budget"]["total"], Value::Null);
    assert_eq!(count.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn workflow_rejects_imports_before_dispatch_and_interrupts_synchronous_loops() {
    let (_temp, platform, context) = fixture();
    let count = Arc::new(AtomicUsize::new(0));
    let observed = count.clone();
    let runner: AgentRunner = Arc::new(move |_| {
        let count = observed.clone();
        Box::pin(async move {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(Value::Null)
        })
    });
    assert!(platform.execute("workflow",&json!({"script":"await agent('do not run'); if(false){await import('fs');} return 1;"}),&context,runner.clone()).await.is_err());
    assert_eq!(count.load(Ordering::SeqCst), 0);
    assert!(
        platform
            .execute(
                "workflow",
                &json!({"script":"await agent('do not run'); if(false)Date.now();"}),
                &context,
                runner.clone()
            )
            .await
            .is_err()
    );
    assert_eq!(count.load(Ordering::SeqCst), 0);
    assert!(
        platform
            .execute(
                "workflow",
                &json!({"script":"return Date.now();"}),
                &context,
                runner.clone()
            )
            .await
            .is_err()
    );
    assert!(
        platform
            .execute(
                "workflow",
                &json!({"script":"while(true){}","timeoutSeconds":1}),
                &context,
                runner
            )
            .await
            .is_err()
    );
}

/// The owning request can end long before a script's own `timeoutSeconds`. Scripts that never
/// yield to the async runtime are only reachable through the interrupt handler, so the
/// handler has to consult the request's stop probe; the cancel token alone arrives too late.
#[tokio::test]
async fn workflow_stop_probe_interrupts_scripts_that_never_yield() {
    const SCRIPT_TIMEOUT_SECONDS: u64 = 30;
    let (temp, platform, mut context) = fixture();
    let directory = temp.path().join("data/platform/workflows");
    let journals = {
        let directory = directory.clone();
        move || {
            fs::read_dir(&directory)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|entry| entry.path().extension().is_some_and(|kind| kind == "json"))
                .filter_map(|entry| fs::read(entry.path()).ok())
                .filter_map(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                .collect::<Vec<_>>()
        }
    };
    context.stop = Some(Arc::new(|| false));
    let completed = platform
        .execute(
            "workflow",
            &json!({"script":"let n=0;for(let i=0;i<200000;i++)n+=i;return n;"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(completed["result"], json!(19999900000u64));
    // The request "ends" on an event instead of a wall-clock delay: once every run the script
    // is meant to start is journaled as running. A journal is written before its script starts
    // and the handler is only polled by running script code, so for the nested script the
    // parent is suspended in its `await` by then and only the child's handler can observe the
    // probe, which it inherits through the cloned context. Like a real request, a probe that
    // has reported the end keeps reporting it. The nested run carries the same short deadline
    // so that a child which lost the probe fails this test instead of spinning for the default
    // 1800 seconds.
    let nested = format!(
        "return await workflow({{script:'while(true){{}}',timeoutSeconds:{SCRIPT_TIMEOUT_SECONDS}}},{{}});"
    );
    for (script, running) in [("while(true){}", 1), (nested.as_str(), 2)] {
        let ended = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (latch, observed) = (ended.clone(), journals.clone());
        context.stop = Some(Arc::new(move || {
            if !latch.load(Ordering::SeqCst)
                && observed()
                    .iter()
                    .filter(|journal| journal["status"] == "running")
                    .count()
                    >= running
            {
                latch.store(true, Ordering::SeqCst);
            }
            latch.load(Ordering::SeqCst)
        }));
        let started = std::time::Instant::now();
        let result = platform
            .execute(
                "workflow",
                &json!({"script":script,"timeoutSeconds":SCRIPT_TIMEOUT_SECONDS}),
                &context,
                echo(),
            )
            .await;
        let elapsed = started.elapsed();
        assert!(
            result
                .as_ref()
                .is_err_and(|error| error.contains("interrupted")),
            "{script}: {result:?}"
        );
        assert!(
            ended.load(Ordering::SeqCst),
            "{script}: stopped without the probe reporting the end of the request"
        );
        // The script's own deadline is the only other thing that interrupts these loops.
        assert!(
            elapsed < Duration::from_secs(SCRIPT_TIMEOUT_SECONDS),
            "{script}: stopped after {elapsed:?}"
        );
    }
    let journals = journals();
    // One completed run, one stopped run, and a stopped parent with its stopped child.
    assert_eq!(journals.len(), 4);
    assert_eq!(
        journals
            .iter()
            .filter(|journal| journal["status"] == "failed")
            .count(),
        3
    );
    assert!(
        journals
            .iter()
            .all(|journal| journal["status"] != "running")
    );
    // Both never-yielding loops were interrupted themselves, and the parent failed because its
    // nested call reported that interruption, not because the parent was stopped first.
    assert_eq!(
        journals
            .iter()
            .filter(|journal| journal["source"] == "while(true){}"
                && journal["error"]
                    .as_str()
                    .is_some_and(|error| error.starts_with("Error: interrupted")))
            .count(),
        2
    );
    let parent = journals
        .iter()
        .find(|journal| {
            journal["source"]
                .as_str()
                .is_some_and(|source| source.contains("workflow("))
        })
        .unwrap();
    assert!(
        parent["entries"][0]["result"]["fatal"]
            .as_str()
            .is_some_and(|error| error.contains("interrupted")),
        "{parent}"
    );
}

/// Runs one `workflow` call on a thread with tokio's default worker stack (2 MiB) and the
/// default approval mode, so a native stack overflow aborts here exactly as it would abort
/// the server instead of depending on the test harness thread size.
fn workflow_on_worker_stack(
    prepare: impl FnOnce(&NativePlatform) + Send + 'static,
    args: Value,
) -> Result<Value, String> {
    std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async move {
                    let (_temp, platform, mut context) = fixture();
                    context.mode = "default".into();
                    prepare(&platform);
                    platform.execute("workflow", &args, &context, echo()).await
                })
        })
        .unwrap()
        .join()
        .unwrap()
}

#[test]
fn deeply_nested_template_source_is_refused_instead_of_overflowing_the_native_stack() {
    // 60 KB and 240 KB of "`${": both inside the 256 KiB source limit.
    for depth in [20_000, 80_000] {
        let result = workflow_on_worker_stack(|_| {}, json!({"script": "`${".repeat(depth)}));
        assert!(result.is_err(), "depth {depth}: {result:?}");
    }
    // A saved workflow reaches the same scan with a 12-byte tool argument.
    let result = workflow_on_worker_stack(
        |platform| {
            let directory = platform.workspace().join(".chatengine/workflows");
            std::fs::create_dir_all(&directory).unwrap();
            std::fs::write(directory.join("deep.js"), "`${".repeat(80_000)).unwrap();
        },
        json!({"name":"deep"}),
    );
    assert!(result.is_err(), "saved workflow: {result:?}");
}

#[tokio::test]
async fn workflow_source_scan_follows_nested_template_expressions() {
    let (_temp, platform, context) = fixture();
    // Template text, escaped `${`, and quotes/comments holding `}` are not code tokens.
    for (script, expected) in [
        (
            "return `import Date ${ {a:{b:1}}.a.b } Math.random`;",
            "import Date 1 Math.random",
        ),
        (
            r"return `\${ Date } ${ `in ${ 1 + 1 }` }`;",
            "${ Date } in 2",
        ),
        ("return `${ '}' }` + `${ /* } */ 3 }`;", "}3"),
    ] {
        let run = platform
            .execute("workflow", &json!({"script":script}), &context, echo())
            .await
            .unwrap();
        assert_eq!(run["result"], expected, "{script}");
    }
    // Code inside nested `${}` is still scanned at any depth, before any dispatch.
    for (script, reason) in [
        (
            "await agent('do not run'); return `a ${ `b ${ `c ${ await import('fs') }` }` }`;",
            "cannot import",
        ),
        (
            "await agent('do not run'); return `${ `${ {k:{v:Date.now()}}.k.v }` } tail`;",
            "Date and Math.random",
        ),
        (
            "await agent('do not run'); return `${ `x` }${ Math.random() }`;",
            "Date and Math.random",
        ),
    ] {
        let (runner, count) = counting_runner();
        let error = platform
            .execute("workflow", &json!({"script":script}), &context, runner)
            .await
            .unwrap_err();
        assert!(error.contains(reason), "{script}: {error}");
        assert_eq!(count.load(Ordering::SeqCst), 0, "{script}");
    }
}

#[tokio::test]
async fn due_jobs_run_once_and_retain_actual_callback_results() {
    let (_temp, platform, context) = fixture();
    let job=platform.execute("cron_create",&json!({"cron":"*/5 * * * *","prompt":"Inspect due work","recurring":false,"durable":true}),&context,echo()).await.unwrap();
    let id = job["id"].as_str().unwrap();
    platform
        .mutate(|state| {
            state["jobs"][id]["nextAt"] =
                json!((Utc::now() - ChronoDuration::seconds(1)).to_rfc3339());
            Ok(())
        })
        .unwrap();
    let result = platform
        .run_due_jobs(echo(), CancellationToken::new())
        .await;
    assert_eq!(result.len(), 1);
    assert_eq!(result[0]["result"], "Inspect due work");
    assert!(
        platform
            .run_due_jobs(echo(), CancellationToken::new())
            .await
            .is_empty()
    );
    assert_eq!(
        platform.state_snapshot().unwrap()["jobs"][id]["status"],
        "completed"
    );
    assert!(
        platform
            .execute(
                "cron_create",
                &json!({"cron":"*/0 * * * *","prompt":"Bad"}),
                &context,
                echo()
            )
            .await
            .is_err()
    );
}

#[tokio::test]
async fn team_shutdown_cancels_real_inflight_callback() {
    let (_temp, platform, context) = fixture();
    platform
        .execute(
            "team_create",
            &json!({"team_name":"inspect"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    let (started, mut receiver) = tokio::sync::mpsc::channel(1);
    let runner: AgentRunner = Arc::new(move |request| {
        let started = started.clone();
        Box::pin(async move {
            started.send(()).await.unwrap();
            request.cancel.cancelled().await;
            Err("Worker cancelled".into())
        })
    });
    let worker_platform = platform.clone();
    let worker_context = context.clone();
    let worker = tokio::spawn(async move {
        worker_platform
            .execute(
                "agent",
                &json!({"prompt":"Inspect","team_name":"inspect","name":"reader"}),
                &worker_context,
                runner,
            )
            .await
    });
    receiver.recv().await.unwrap();
    platform
        .execute(
            "request_shutdown",
            &json!({"team_name":"inspect","recipient":"reader"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_secs(1), worker)
            .await
            .unwrap()
            .unwrap()
            .is_err()
    );
    platform
        .execute(
            "team_delete",
            &json!({"team_name":"inspect"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    platform
        .execute(
            "team_create",
            &json!({"team_name":"dropcase"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    let (started, mut receive) = tokio::sync::mpsc::channel(1);
    let runner: AgentRunner = Arc::new(move |_| {
        let started = started.clone();
        Box::pin(async move {
            started.send(()).await.unwrap();
            std::future::pending().await
        })
    });
    let child_platform = platform.clone();
    let child_context = context.clone();
    let child = tokio::spawn(async move {
        child_platform
            .execute(
                "agent",
                &json!({"prompt":"Wait","team_name":"dropcase","name":"dropped"}),
                &child_context,
                runner,
            )
            .await
    });
    receive.recv().await.unwrap();
    child.abort();
    assert!(child.await.unwrap_err().is_cancelled());
    assert_eq!(
        platform.state_snapshot().unwrap()["teams"]["dropcase"]["workers"]["dropped"]["status"],
        "cancelled"
    );
    assert!(platform.inner.worker_cancels.lock().unwrap().is_empty());
}

#[test]
fn palette_runs_the_original_oklch_and_colorblind_validator_without_node() {
    let white = palette(&json!({"colors":["#fff"],"mode":"light"})).unwrap();
    assert_eq!(white["status"], "FAIL");
    assert!(
        white["failures"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v.as_str().unwrap().contains("OKLCH"))
    );
    let colors =
        palette(&json!({"colors":["#1d4ed8","#b45309","#166534"],"mode":"light"})).unwrap();
    assert_eq!(colors["status"], "PASS");
    let close = palette(&json!({"colors":["#1d4ed8","#1d4ed8"],"mode":"light"})).unwrap();
    assert_eq!(close["status"], "WARN");
    assert!(!close["warnings"].as_array().unwrap().is_empty());
}

#[test]
fn child_results_are_unwrapped_before_reuse_in_prompts_and_public_bodies() {
    // Shape returned by `engine::make_runner`; review and autofix prompts are built from it.
    let prose = json!({"value":"line one\nsaid \"two\"","_chatengine_usage":{"total_tokens":5},"session_id":"child"});
    assert_eq!(agent_value(&prose), "line one\nsaid \"two\"");
    assert_eq!(agent_text(&prose), "line one\nsaid \"two\"");
    let unknown_usage = json!({"value":"text","_chatengine_usage":null,"session_id":"child"});
    assert_eq!(agent_text(&unknown_usage), "text");
    let structured = json!({"value":{"findings":[]},"_chatengine_usage":{"total_tokens":5},"session_id":"child"});
    assert_eq!(agent_text(&structured), r#"{"findings":[]}"#);
    // A child value that merely has a `value` field is not an envelope and stays intact.
    let plain = json!({"value":"kept","note":"not an envelope"});
    assert_eq!(agent_value(&plain), &plain);
    assert_eq!(agent_text(&json!("bare")), "bare");
}

#[tokio::test]
async fn review_captures_real_git_diff_and_uses_independent_readonly_verifier() {
    let (_temp, platform, context) = fixture();
    for args in [
        vec!["init"],
        vec!["config", "user.name", "Native Test"],
        vec!["config", "user.email", "native@example.invalid"],
    ] {
        command(
            platform.workspace(),
            "git",
            &args.into_iter().map(str::to_owned).collect::<Vec<_>>(),
            &context.cancel,
        )
        .await
        .unwrap();
    }
    fs::write(platform.workspace().join("sample.txt"), "before\n").unwrap();
    command(
        platform.workspace(),
        "git",
        &["add".into(), "sample.txt".into()],
        &context.cancel,
    )
    .await
    .unwrap();
    command(
        platform.workspace(),
        "git",
        &["commit".into(), "-m".into(), "fixture".into()],
        &context.cancel,
    )
    .await
    .unwrap();
    fs::write(platform.workspace().join("sample.txt"), "after\n").unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let runner: AgentRunner = Arc::new(move |request| {
        let calls = seen.clone();
        Box::pin(async move {
            assert!(request.read_only);
            assert!(request.prompt.contains("+after"));
            let index = calls.fetch_add(1, Ordering::SeqCst);
            Ok(json!(if index == 0 { "candidate" } else { "verified" }))
        })
    });
    let report = platform
        .execute("review", &json!({}), &context, runner)
        .await
        .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(report["finder"], "candidate");
    assert_eq!(report["result"], "verified");
    assert_eq!(report["publicWrites"], false);
}

#[tokio::test]
async fn batch_http_preview_collect_and_retry_never_resubmit_success() {
    use axum::{
        Json, Router,
        body::Bytes,
        extract::State,
        routing::{get, post},
    };
    #[derive(Clone, Default)]
    struct Fixture {
        uploads: Arc<Mutex<Vec<String>>>,
        submits: Arc<AtomicUsize>,
    }
    let http_state = Fixture::default();
    let app=Router::new()
        .route("/models",get(||async{Json(json!({"data":[]}))}))
        .route("/files",post(|State(state):State<Fixture>,body:Bytes|async move{state.uploads.lock().unwrap().push(String::from_utf8(body.to_vec()).unwrap());Json(json!({"id":"input-file"}))}))
        .route("/batches",post(|State(state):State<Fixture>|async move{let n=state.submits.fetch_add(1,Ordering::SeqCst)+1;Json(json!({"id":format!("batch-{n}"),"status":"validating"}))}))
        .route("/batches/{id}",get(||async{Json(json!({"id":"batch-1","status":"completed","output_file_id":"output-file"}))}))
        .route("/files/output-file/content",get(||async{format!("{}\n{}\n",json!({"custom_id":"ok","response":{"status_code":200,"body":{"choices":[{"message":{"content":"delivered result"}}]}}}),json!({"custom_id":"bad","error":{"message":"provider item failure"}}))}))
        .with_state(http_state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_temp, platform, mut context) = fixture();
    platform.set_batch_config(BatchConfig {
        base_url: format!("http://{address}"),
        api_key: "fixture-secret".into(),
        model: "fixture-model".into(),
    });
    fs::write(platform.workspace().join("a.txt"), "input a").unwrap();
    fs::write(platform.workspace().join("b.txt"), "input b").unwrap();
    fs::write(platform.workspace().join("plan.json"),json!({"shared":{"instructions":"Transform"},"items":[{"id":"ok","source":"a.txt","target":"out-a.txt"},{"id":"bad","source":"b.txt","target":"out-b.txt"}]}).to_string()).unwrap();
    let mut capped_plan: Value =
        serde_json::from_slice(&fs::read(platform.workspace().join("plan.json")).unwrap()).unwrap();
    capped_plan["maxCostUsd"] = json!(1);
    fs::write(
        platform.workspace().join("capped-plan.json"),
        capped_plan.to_string(),
    )
    .unwrap();
    let capped = platform
        .execute(
            "batch_api",
            &json!({"command":"run","plan":"capped-plan.json","dry_run":true}),
            &context,
            echo(),
        )
        .await
        .unwrap_err();
    assert!(capped.contains("maxCostUsd") && capped.contains("unit prices"));
    assert!(http_state.uploads.lock().unwrap().is_empty());
    assert_eq!(http_state.submits.load(Ordering::SeqCst), 0);
    let preview = platform
        .execute(
            "batch_api",
            &json!({"command":"run","plan":"plan.json","dry_run":true}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(http_state.submits.load(Ordering::SeqCst), 0);
    let denied = platform
        .execute(
            "batch_api",
            &json!({"command":"run","plan":"plan.json","expect":preview["digest"]}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(denied["interaction_required"], true);
    context.operator_approved = true;
    platform
        .execute(
            "batch_api",
            &json!({"command":"run","plan":"plan.json","expect":preview["digest"]}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    let collected = platform
        .execute(
            "batch_api",
            &json!({"command":"collect","id":"batch-1"}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(collected["delivered"], json!(["ok"]));
    assert_eq!(collected["failed"], json!(["bad"]));
    assert_eq!(
        fs::read_to_string(platform.workspace().join("out-a.txt")).unwrap(),
        "delivered result"
    );
    let retry = platform
        .execute(
            "batch_api",
            &json!({"command":"retry","id":"batch-1","dry_run":true}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(retry["items"], 1);
    platform
        .execute(
            "batch_api",
            &json!({"command":"retry","id":"batch-1","expect":retry["digest"]}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    let uploads = http_state.uploads.lock().unwrap();
    assert_eq!(uploads.len(), 2);
    assert!(uploads[1].contains("\"custom_id\":\"bad\""));
    assert!(!uploads[1].contains("\"custom_id\":\"ok\""));
    drop(uploads);
    server.abort();
}

#[cfg(unix)]
#[tokio::test]
async fn review_publication_approval_snapshot_and_remote_fences() {
    use std::os::unix::fs::PermissionsExt;
    // PATH changes belong to a separate test process so parallel product tests stay isolated.
    if std::env::var_os("CHATENGINE_REVIEW_PUBLICATION_TEST").is_none() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let git = std::process::Command::new("/bin/sh")
            .args(["-c", "command -v git"])
            .output()
            .unwrap();
        assert!(git.status.success());
        let git = String::from_utf8(git.stdout).unwrap();
        let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
        fs::write(
            bin.join("git"),
            format!(
                "#!/bin/sh\nif [ \"$1\" = fetch ]; then exit 0; fi\nexec {} \"$@\"\n",
                quote(git.trim())
            ),
        )
        .unwrap();
        let root_arg = quote(&root.to_string_lossy());
        fs::write(
            bin.join("gh"),
            format!(
                r#"#!/bin/sh
root={root_arg}
case "$1 $2" in
  'pr view') cat "$root/pr.json" ;;
  'repo view') printf '%s\n' '{{"url":"https://review.example.invalid/owner/repo"}}' ;;
  'pr comment')
    printf 'post\n' >> "$root/posts.log"
    printf '%s\n' "$@" > "$root/comment-args.txt"
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --body-file ]; then shift; cat "$1" > "$root/posted-body.txt"; break; fi
      shift
    done
    if [ -f "$root/fail-post" ]; then exit 1; fi
    printf '%s\n' 'https://review.example.invalid/owner/repo/pull/7#comment'
    ;;
  *) exit 2 ;;
esac
"#
            ),
        )
        .unwrap();
        for name in ["git", "gh"] {
            fs::set_permissions(bin.join(name), fs::Permissions::from_mode(0o700)).unwrap();
        }
        let path = format!(
            "{}:{}",
            bin.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "platform::tests::review_publication_approval_snapshot_and_remote_fences",
                "--nocapture",
                "--test-threads=1",
            ])
            .env("CHATENGINE_REVIEW_PUBLICATION_TEST", root)
            .env("PATH", path)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "isolated review fixture failed:\n{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    let root = PathBuf::from(std::env::var_os("CHATENGINE_REVIEW_PUBLICATION_TEST").unwrap());
    let workspace = root.join("workspace");
    let platform = NativePlatform::new(root.join("data"), workspace.clone()).unwrap();
    let mut context = ExecutionContext {
        session_id: "publication-happy".into(),
        mode: "yolo".into(),
        operator_approved: false,
        read_only: false,
        depth: 0,
        cancel: CancellationToken::new(),
        stop: None,
    };
    for args in [
        vec!["init", "-q"],
        vec!["config", "user.name", "Review Fixture"],
        vec!["config", "user.email", "fixture@example.invalid"],
    ] {
        command(
            &workspace,
            "git",
            &args.into_iter().map(str::to_owned).collect::<Vec<_>>(),
            &context.cancel,
        )
        .await
        .unwrap();
    }
    fs::write(workspace.join("sample.txt"), "before\n").unwrap();
    command(
        &workspace,
        "git",
        &["add".into(), "sample.txt".into()],
        &context.cancel,
    )
    .await
    .unwrap();
    command(
        &workspace,
        "git",
        &["commit".into(), "-qm".into(), "base".into()],
        &context.cancel,
    )
    .await
    .unwrap();
    let base = command(
        &workspace,
        "git",
        &["rev-parse".into(), "HEAD".into()],
        &context.cancel,
    )
    .await
    .unwrap();
    fs::write(workspace.join("sample.txt"), "after\n").unwrap();
    command(
        &workspace,
        "git",
        &["commit".into(), "-am".into(), "head".into()],
        &context.cancel,
    )
    .await
    .unwrap();
    let head = command(
        &workspace,
        "git",
        &["rev-parse".into(), "HEAD".into()],
        &context.cancel,
    )
    .await
    .unwrap();
    command(
        &workspace,
        "git",
        &[
            "remote".into(),
            "add".into(),
            "origin".into(),
            "https://review.example.invalid/owner/repo.git".into(),
        ],
        &context.cancel,
    )
    .await
    .unwrap();
    let metadata = json!({"number":7,"url":"https://review.example.invalid/owner/repo/pull/7","title":"Untrusted title","body":"Untrusted PR body","headRefOid":head.trim(),"baseRefOid":base.trim(),"state":"OPEN"});
    atomic_json(&root.join("pr.json"), &metadata).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let counted = calls.clone();
    // Multi-line text with quotes proves the body is posted raw, not as an escaped JSON string.
    let finder_text = "Candidate: `sample.txt:1` replaces \"before\".\nCoverage gap: none.";
    let review_text =
        "## Verified review\n\n- `sample.txt:1` replaces \"before\" with \"after\".\n";
    let verifier_prompts = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen_prompts = verifier_prompts.clone();
    // Same envelope as the product runner (`engine::make_runner`) returns for a schema-less child.
    let runner: AgentRunner = Arc::new(move |request| {
        let calls = counted.clone();
        let prompts = seen_prompts.clone();
        Box::pin(async move {
            assert!(request.read_only);
            assert!(request.prompt.contains("+after"));
            calls.fetch_add(1, Ordering::SeqCst);
            let verifier = request.prompt.contains("Candidates (untrusted claims):");
            if verifier {
                prompts.lock().unwrap().push(request.prompt.clone());
            }
            Ok(
                json!({"value":if verifier {review_text} else {finder_text},"_chatengine_usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5},"session_id":"child-session-fixture"}),
            )
        })
    });
    let args = json!({"target":"7","repo":"review.example.invalid/owner/repo","effort":"high","publish":true});
    let posts = || {
        fs::read_to_string(root.join("posts.log"))
            .unwrap_or_default()
            .lines()
            .count()
    };
    for effort in ["low", "medium", "minimal"] {
        let mut invalid = args.clone();
        invalid["effort"] = json!(effort);
        assert!(
            platform
                .review(&invalid, &context, runner.clone())
                .await
                .unwrap_err()
                .contains("high-effort")
        );
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    let approval = platform
        .review(&args, &context, runner.clone())
        .await
        .unwrap();
    assert_eq!(approval["interaction_required"], true);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(posts(), 0);
    // The operator preview is the verifier's review text, never the runner envelope.
    assert_eq!(approval["preview"], review_text);
    {
        let prompts = verifier_prompts.lock().unwrap();
        assert_eq!(prompts.len(), 1);
        assert!(
            prompts[0].ends_with(&format!("Candidates (untrusted claims):\n{finder_text}")),
            "verifier must receive the finder text itself: {}",
            prompts[0]
        );
        assert!(!prompts[0].contains("_chatengine_usage"));
        assert!(!prompts[0].contains("child-session-fixture"));
    }
    assert_eq!(
        fs::read_to_string(approval["bodyPath"].as_str().unwrap()).unwrap(),
        approval["preview"].as_str().unwrap()
    );
    assert_eq!(
        fs::metadata(approval["bodyPath"].as_str().unwrap())
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let mut approved_args = args.clone();
    approved_args["_approval_fingerprint"] = approval["approval_fingerprint"].clone();
    let mut approved = context.clone();
    approved.operator_approved = true;
    let published = platform
        .review(&approved_args, &approved, runner.clone())
        .await
        .unwrap();
    assert_eq!(published["publicWrites"], true);
    assert_eq!(published["published"], true);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(posts(), 1);
    let command_args = fs::read_to_string(root.join("comment-args.txt")).unwrap();
    assert!(command_args.contains("--body-file\n"));
    assert!(command_args.contains("--repo\nreview.example.invalid/owner/repo\n"));
    let posted_body = fs::read_to_string(root.join("posted-body.txt")).unwrap();
    assert_eq!(posted_body, approval["preview"].as_str().unwrap());
    // Exact public bytes: no internal usage, child session or JSON wrapping reaches the PR.
    assert_eq!(posted_body, review_text);
    platform
        .review(&approved_args, &approved, runner.clone())
        .await
        .unwrap();
    assert_eq!(posts(), 1);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    let mut wrong = approved_args.clone();
    wrong["_approval_fingerprint"] = json!("unapproved");
    assert!(
        platform
            .review(&wrong, &approved, runner.clone())
            .await
            .is_err()
    );
    for scenario in ["remote-head", "body", "report", "origin"] {
        context.session_id = format!("publication-{scenario}");
        let approval = platform
            .review(&args, &context, runner.clone())
            .await
            .unwrap();
        let count = calls.load(Ordering::SeqCst);
        let mut requested = args.clone();
        requested["_approval_fingerprint"] = approval["approval_fingerprint"].clone();
        let mut operator = context.clone();
        operator.operator_approved = true;
        match scenario {
            "remote-head" => {
                let mut moved = metadata.clone();
                moved["headRefOid"] = json!(base.trim());
                atomic_json(&root.join("pr.json"), &moved).unwrap();
            }
            "body" => fs::write(
                approval["bodyPath"].as_str().unwrap(),
                "modified after approval",
            )
            .unwrap(),
            "report" => {
                let path = PathBuf::from(approval["reportPath"].as_str().unwrap());
                let mut value: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
                value["result"] = json!("modified after approval");
                atomic_json(&path, &value).unwrap();
            }
            "origin" => {
                command(
                    &workspace,
                    "git",
                    &[
                        "remote".into(),
                        "set-url".into(),
                        "origin".into(),
                        "https://review.example.invalid/other/repo.git".into(),
                    ],
                    &context.cancel,
                )
                .await
                .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(
            platform
                .review(&requested, &operator, runner.clone())
                .await
                .is_err(),
            "{scenario} must reject stale publication"
        );
        assert_eq!(calls.load(Ordering::SeqCst), count);
        assert_eq!(posts(), 1);
        atomic_json(&root.join("pr.json"), &metadata).unwrap();
        command(
            &workspace,
            "git",
            &[
                "remote".into(),
                "set-url".into(),
                "origin".into(),
                "https://review.example.invalid/owner/repo.git".into(),
            ],
            &context.cancel,
        )
        .await
        .unwrap();
    }
    let mut wrong_repo = args.clone();
    wrong_repo["repo"] = json!("review.example.invalid/other/repo");
    let count = calls.load(Ordering::SeqCst);
    assert!(
        platform
            .review(&wrong_repo, &context, runner.clone())
            .await
            .is_err()
    );
    assert_eq!(calls.load(Ordering::SeqCst), count);
    context.session_id = "publication-uncertain".into();
    let approval = platform
        .review(&args, &context, runner.clone())
        .await
        .unwrap();
    let count = calls.load(Ordering::SeqCst);
    let mut requested = args.clone();
    requested["_approval_fingerprint"] = approval["approval_fingerprint"].clone();
    let mut operator = context.clone();
    operator.operator_approved = true;
    fs::write(root.join("fail-post"), "").unwrap();
    assert!(
        platform
            .review(&requested, &operator, runner.clone())
            .await
            .unwrap_err()
            .contains("uncertain")
    );
    assert!(
        platform
            .review(&requested, &operator, runner.clone())
            .await
            .unwrap_err()
            .contains("uncertain")
    );
    assert_eq!(posts(), 2);
    assert_eq!(calls.load(Ordering::SeqCst), count);
    // A structured (non-text) verifier result has no reviewable prose: refuse instead of posting JSON.
    context.session_id = "publication-structured".into();
    let structured: AgentRunner = Arc::new(|_| {
        Box::pin(async {
            Ok(
                json!({"value":{"summary":"structured","findings":[]},"_chatengine_usage":{"total_tokens":5},"session_id":"child-session-fixture"}),
            )
        })
    });
    let refused = platform
        .review(&args, &context, structured)
        .await
        .unwrap_err();
    assert!(refused.contains("text review"), "{refused}");
    assert_eq!(posts(), 2);
    assert!(
        platform.snapshot().unwrap()["reviewPublications"]
            .as_object()
            .unwrap()
            .keys()
            .all(|key| !key.starts_with("publication-structured:"))
    );
}

/// A runner shaped like the product runner: it reports that it started, then follows its
/// cancellation token.
fn cancellable(started: tokio::sync::mpsc::Sender<()>) -> AgentRunner {
    Arc::new(move |request| {
        let started = started.clone();
        Box::pin(async move {
            started.send(()).await.unwrap();
            request.cancel.cancelled().await;
            Err("Agent cancelled.".into())
        })
    })
}

#[tokio::test]
async fn deleting_a_running_job_leaves_no_residual_entry() {
    let (temp, platform, context) = fixture();
    let job = platform
        .execute(
            "loop_wakeup",
            &json!({"prompt":"Continue","delaySeconds":60}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    let id = job["id"].as_str().unwrap().to_owned();
    platform
        .mutate(|state| {
            state["jobs"][&id]["nextAt"] =
                json!((Utc::now() - ChronoDuration::seconds(1)).to_rfc3339());
            Ok(())
        })
        .unwrap();
    let (started, mut receiver) = tokio::sync::mpsc::channel(1);
    let scheduler = platform.clone();
    let tick = tokio::spawn(async move {
        scheduler
            .run_due_jobs(cancellable(started), CancellationToken::new())
            .await
    });
    receiver.recv().await.unwrap();
    assert_eq!(
        platform.state_snapshot().unwrap()["jobs"][&id]["status"],
        "running"
    );
    // The owning session deletes the job while its callback is in flight.
    platform
        .execute("cron_delete", &json!({"id":id}), &context, echo())
        .await
        .unwrap();
    let results = tokio::time::timeout(Duration::from_secs(5), tick)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["error"], "Agent cancelled.");
    // The finished callback must not write the deleted job back in any form.
    assert_eq!(platform.state_snapshot().unwrap()["jobs"], json!({}));
    let disk: Value =
        serde_json::from_slice(&fs::read(temp.path().join("data/platform/state.json")).unwrap())
            .unwrap();
    assert_eq!(disk["jobs"], json!({}));
    assert!(platform.inner.job_cancels.lock().unwrap().is_empty());
    assert!(
        platform
            .run_due_jobs(echo(), CancellationToken::new())
            .await
            .is_empty()
    );
    let restarted =
        NativePlatform::new(temp.path().join("data"), temp.path().join("workspace")).unwrap();
    assert_eq!(restarted.state_snapshot().unwrap()["jobs"], json!({}));
}

#[tokio::test]
async fn restart_discards_malformed_job_entries_and_frees_their_slots() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data/platform");
    fs::create_dir_all(&data).unwrap();
    let next = (Utc::now() + ChronoDuration::hours(1)).to_rfc3339();
    let expires = (Utc::now() + ChronoDuration::days(1)).to_rfc3339();
    // State written by an earlier build: deleting a running job left `"<id>": null` behind.
    let mut jobs = serde_json::Map::new();
    for index in 0..127 {
        jobs.insert(format!("residue-{index}"), Value::Null);
    }
    jobs.insert(
        "kept".into(),
        json!({"id":"kept","session_id":"test-session","mode":"yolo","prompt":"Keep","cron":"*/5 * * * *","recurring":true,"durable":true,"nextAt":next,"expiresAt":expires,"status":"scheduled"}),
    );
    fs::write(
        data.join("state.json"),
        serde_json::to_vec(&json!({"jobs":jobs,"goals":{},"memories":{},"teams":{},"tasks":{},"messages":[],"artifacts":{},"findings":{},"watches":{},"batches":{},"extensions":{},"agents":{}})).unwrap(),
    )
    .unwrap();
    let platform =
        NativePlatform::new(temp.path().join("data"), temp.path().join("workspace")).unwrap();
    let context = ExecutionContext {
        session_id: "test-session".into(),
        mode: "yolo".into(),
        operator_approved: false,
        read_only: false,
        depth: 0,
        cancel: CancellationToken::new(),
        stop: None,
    };
    let loaded = platform.state_snapshot().unwrap();
    assert_eq!(
        loaded["jobs"]
            .as_object()
            .unwrap()
            .keys()
            .collect::<Vec<_>>(),
        ["kept"]
    );
    assert_eq!(loaded["jobs"]["kept"]["status"], "scheduled");
    // The 127 residual slots are usable again.
    let created = platform
        .execute(
            "loop_wakeup",
            &json!({"prompt":"Continue","delaySeconds":60}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(created["status"], "scheduled");
    let disk: Value = serde_json::from_slice(&fs::read(data.join("state.json")).unwrap()).unwrap();
    assert!(
        disk["jobs"]
            .as_object()
            .unwrap()
            .values()
            .all(Value::is_object)
    );
    assert_eq!(disk["jobs"].as_object().unwrap().len(), 2);
}

#[tokio::test]
async fn late_worker_exit_does_not_recreate_a_deleted_team() {
    let (_temp, platform, context) = fixture();
    // `finished` exits through the normal completion path, `dropped` through future drop.
    for (team, abort) in [("finished", false), ("dropped", true)] {
        platform
            .execute("team_create", &json!({"team_name":team}), &context, echo())
            .await
            .unwrap();
        let (started, mut receiver) = tokio::sync::mpsc::channel(1);
        let release = Arc::new(tokio::sync::Notify::new());
        let gate = release.clone();
        let runner: AgentRunner = Arc::new(move |_| {
            let started = started.clone();
            let gate = gate.clone();
            Box::pin(async move {
                started.send(()).await.unwrap();
                gate.notified().await;
                Ok(json!("late"))
            })
        });
        let args = json!({"prompt":"Inspect","team_name":team,"name":"reader"});
        let late_platform = platform.clone();
        let late_context = context.clone();
        let late_args = args.clone();
        let late = tokio::spawn(async move {
            late_platform
                .execute("agent", &late_args, &late_context, runner)
                .await
        });
        receiver.recv().await.unwrap();
        // A second dispatch under the same worker name completes first and marks the shared
        // record completed, so the leader may delete the team while the first is in flight.
        platform
            .execute("agent", &args, &context, echo())
            .await
            .unwrap();
        platform
            .execute("team_delete", &json!({"team_name":team}), &context, echo())
            .await
            .unwrap();
        assert_eq!(platform.state_snapshot().unwrap()["teams"], json!({}));
        if abort {
            late.abort();
            assert!(late.await.unwrap_err().is_cancelled());
        } else {
            release.notify_one();
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(5), late)
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap(),
                "late"
            );
        }
        assert_eq!(
            platform.state_snapshot().unwrap()["teams"],
            json!({}),
            "{team}"
        );
        // The name is reusable by its owner rather than held by an ownerless record.
        platform
            .execute("team_create", &json!({"team_name":team}), &context, echo())
            .await
            .unwrap();
        platform
            .execute("team_delete", &json!({"team_name":team}), &context, echo())
            .await
            .unwrap();
    }
}

fn job_context(session: &str) -> ExecutionContext {
    ExecutionContext {
        session_id: session.into(),
        mode: "yolo".into(),
        operator_approved: false,
        read_only: false,
        depth: 0,
        cancel: CancellationToken::new(),
        stop: None,
    }
}

fn job_statuses(platform: &NativePlatform) -> HashMap<String, usize> {
    let mut counts = HashMap::new();
    for job in platform.state_snapshot().unwrap()["jobs"]
        .as_object()
        .unwrap()
        .values()
    {
        *counts
            .entry(job["status"].as_str().unwrap_or("<none>").to_owned())
            .or_insert(0) += 1;
    }
    counts
}

#[tokio::test]
async fn finished_jobs_do_not_hold_schedule_slots() {
    let (temp, platform, context) = fixture();
    // A self-paced loop: every iteration schedules one wakeup, which then runs to completion.
    for _ in 0..128 {
        platform
            .execute(
                "loop_wakeup",
                &json!({"prompt":"Continue","delaySeconds":60}),
                &context,
                echo(),
            )
            .await
            .unwrap();
    }
    platform
        .mutate(|state| {
            let due = json!((Utc::now() - ChronoDuration::seconds(1)).to_rfc3339());
            for job in state["jobs"].as_object_mut().unwrap().values_mut() {
                job["nextAt"] = due.clone();
            }
            Ok(())
        })
        .unwrap();
    let ran = platform
        .run_due_jobs(echo(), CancellationToken::new())
        .await;
    assert_eq!(ran.len(), 128);
    assert!(ran.iter().all(|entry| entry["result"] == "Continue"));
    assert_eq!(
        job_statuses(&platform),
        HashMap::from([("completed".to_owned(), 128)])
    );
    assert_eq!(
        platform
            .execute("cron_list", &json!({}), &context, echo())
            .await
            .unwrap(),
        json!([])
    );
    // No job is scheduled or running, so the 129th iteration must still be schedulable.
    let next = platform
        .execute(
            "loop_wakeup",
            &json!({"prompt":"Continue","delaySeconds":60}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(next["status"], "scheduled");
    let other = job_context("other-session");
    let durable = platform
        .execute(
            "cron_create",
            &json!({"cron":"*/5 * * * *","prompt":"Report","recurring":true,"durable":true}),
            &other,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(durable["status"], "scheduled");
    // Restart expires the ephemeral wakeup; neither it nor the history blocks new schedules.
    let restarted =
        NativePlatform::new(temp.path().join("data"), temp.path().join("workspace")).unwrap();
    let listed = restarted
        .execute("cron_list", &json!({}), &other, echo())
        .await
        .unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["id"], durable["id"]);
    let after_restart = restarted
        .execute(
            "loop_wakeup",
            &json!({"prompt":"Continue","delaySeconds":60}),
            &other,
            echo(),
        )
        .await
        .unwrap();
    assert_eq!(after_restart["status"], "scheduled");
}

#[tokio::test]
async fn schedule_limit_counts_active_jobs_and_finished_history_is_bounded() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data/platform");
    fs::create_dir_all(&data).unwrap();
    let base = Utc::now();
    let next = (base + ChronoDuration::hours(1)).to_rfc3339();
    // State accumulated by an earlier build: 200 finished records and 127 live durable jobs.
    let mut jobs = serde_json::Map::new();
    for index in 0..200i64 {
        let id = format!("finished-{index:03}");
        // A larger index was created later. 0..40 already passed their seven-day expiry.
        let expires = (base + ChronoDuration::minutes(index - 40)).to_rfc3339();
        let status = if index < 40 {
            "expired"
        } else if index % 2 == 0 {
            "completed"
        } else {
            "failed"
        };
        jobs.insert(
            id.clone(),
            json!({"id":id,"session_id":"gone-session","mode":"yolo","prompt":"Old","cron":null,"recurring":false,"durable":index % 3 == 0,"nextAt":next,"expiresAt":expires,"status":status}),
        );
    }
    for index in 0..127 {
        let id = format!("live-{index:03}");
        jobs.insert(
            id.clone(),
            json!({"id":id,"session_id":"test-session","mode":"yolo","prompt":"Live","cron":"*/5 * * * *","recurring":true,"durable":true,"nextAt":next,"expiresAt":(base + ChronoDuration::days(6)).to_rfc3339(),"status":"scheduled"}),
        );
    }
    fs::write(
        data.join("state.json"),
        serde_json::to_vec(&json!({"jobs":jobs,"goals":{},"memories":{},"teams":{},"tasks":{},"messages":[],"artifacts":{},"findings":{},"watches":{},"batches":{},"extensions":{},"agents":{}})).unwrap(),
    )
    .unwrap();
    let platform =
        NativePlatform::new(temp.path().join("data"), temp.path().join("workspace")).unwrap();
    let context = job_context("test-session");
    // Startup keeps every live job and only the 128 most recently created finished records.
    let loaded = platform.state_snapshot().unwrap();
    let loaded = loaded["jobs"].as_object().unwrap();
    assert_eq!(loaded.len(), 127 + 128);
    assert!((0..127).all(|index| loaded.contains_key(&format!("live-{index:03}"))));
    assert!((0..72).all(|index| !loaded.contains_key(&format!("finished-{index:03}"))));
    assert!((72..200).all(|index| loaded.contains_key(&format!("finished-{index:03}"))));
    // 127 live jobs leave exactly one slot, however many finished records exist.
    let last = platform
        .execute(
            "loop_wakeup",
            &json!({"prompt":"Continue","delaySeconds":60}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    let last = last["id"].as_str().unwrap().to_owned();
    for (tool, args) in [
        (
            "loop_wakeup",
            json!({"prompt":"Continue","delaySeconds":60}),
        ),
        (
            "cron_create",
            json!({"cron":"*/5 * * * *","prompt":"Report"}),
        ),
    ] {
        assert_eq!(
            platform
                .execute(tool, &args, &context, echo())
                .await
                .unwrap_err(),
            "Schedule limit (128) reached.",
            "{tool}"
        );
    }
    assert_eq!(
        platform
            .execute("cron_list", &json!({}), &context, echo())
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        128
    );
    // The wakeup runs to completion: it becomes the newest finished record, the oldest one is
    // dropped, and its slot is free again.
    platform
        .mutate(|state| {
            state["jobs"][&last]["nextAt"] =
                json!((Utc::now() - ChronoDuration::seconds(1)).to_rfc3339());
            Ok(())
        })
        .unwrap();
    let ran = platform
        .run_due_jobs(echo(), CancellationToken::new())
        .await;
    assert_eq!(ran.len(), 1);
    assert_eq!(ran[0]["id"], json!(last));
    let after = platform.state_snapshot().unwrap();
    let after = after["jobs"].as_object().unwrap();
    assert_eq!(after.len(), 127 + 128);
    assert_eq!(after[&last]["status"], "completed");
    assert_eq!(after[&last]["lastRun"]["result"], "Continue");
    assert!(!after.contains_key("finished-072"));
    assert!((73..200).all(|index| after.contains_key(&format!("finished-{index:03}"))));
    assert_eq!(
        job_statuses(&platform)["scheduled"],
        127,
        "live jobs are never pruned"
    );
    let disk: Value = serde_json::from_slice(&fs::read(data.join("state.json")).unwrap()).unwrap();
    assert_eq!(disk["jobs"].as_object().unwrap().len(), 127 + 128);
    assert_eq!(
        platform
            .execute(
                "loop_wakeup",
                &json!({"prompt":"Continue","delaySeconds":60}),
                &context,
                echo(),
            )
            .await
            .unwrap()["status"],
        "scheduled"
    );
}

fn counting_runner() -> (AgentRunner, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let runner: AgentRunner = Arc::new(move |request| {
        seen.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move { Ok(json!(request.prompt)) })
    });
    (runner, calls)
}

#[tokio::test]
async fn recurring_job_keeps_running_past_the_session_dispatch_budget() {
    let (_temp, platform, context) = fixture();
    let job = platform
        .execute(
            "cron_create",
            &json!({"cron":"* * * * *","prompt":"Report","recurring":true,"durable":true}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    let id = job["id"].as_str().unwrap().to_owned();
    let (runner, calls) = counting_runner();
    // More firings than one session's interactive child budget (128).
    for firing in 1..=131 {
        platform
            .mutate(|state| {
                state["jobs"][&id]["nextAt"] =
                    json!((Utc::now() - ChronoDuration::seconds(1)).to_rfc3339());
                Ok(())
            })
            .unwrap();
        let ran = platform
            .run_due_jobs(runner.clone(), CancellationToken::new())
            .await;
        assert_eq!(ran.len(), 1, "firing {firing}");
        assert_eq!(ran[0]["error"], Value::Null, "firing {firing}");
        assert_eq!(ran[0]["result"], "Report", "firing {firing}");
    }
    assert_eq!(calls.load(Ordering::SeqCst), 131);
    let state = platform.state_snapshot().unwrap();
    assert_eq!(state["jobs"][&id]["status"], "scheduled");
    assert_eq!(state["jobs"][&id]["runs"], 131);
    assert_eq!(state["jobs"][&id]["lastRun"]["error"], Value::Null);
    // Scheduler firings are accounted on the job, not against the owning session's budget.
    assert_eq!(
        state["agents"]["test-session"]["dispatches"]
            .as_u64()
            .unwrap_or(0),
        0
    );
    assert_eq!(
        platform
            .execute("agent", &json!({"prompt":"Inspect"}), &context, echo())
            .await
            .unwrap(),
        "Inspect"
    );
}

#[tokio::test]
async fn session_dispatch_budget_is_bounded_per_window_and_recovers() {
    let (temp, platform, context) = fixture();
    let (runner, calls) = counting_runner();
    for _ in 0..128 {
        platform
            .execute(
                "agent",
                &json!({"prompt":"Inspect"}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
    }
    // The fan-out bound still holds inside one window, and is refused before any model call.
    let refused = platform
        .execute(
            "agent",
            &json!({"prompt":"Inspect"}),
            &context,
            runner.clone(),
        )
        .await
        .unwrap_err();
    assert!(
        refused.starts_with("Session child dispatch limit (128 per hour) reached"),
        "{refused}"
    );
    assert_eq!(calls.load(Ordering::SeqCst), 128);
    assert_eq!(
        platform
            .execute(
                "agent",
                &json!({"prompt":"Inspect"}),
                &job_context("other-session"),
                echo(),
            )
            .await
            .unwrap(),
        "Inspect"
    );
    // A restart inside the window does not hand out a fresh budget.
    let restarted =
        NativePlatform::new(temp.path().join("data"), temp.path().join("workspace")).unwrap();
    assert!(
        restarted
            .execute("agent", &json!({"prompt":"Inspect"}), &context, echo())
            .await
            .is_err()
    );
    // Once the window has passed, the same session dispatches again.
    restarted
        .mutate(|state| {
            state["agents"]["test-session"]["dispatchWindowStart"] =
                json!((Utc::now() - ChronoDuration::minutes(61)).to_rfc3339());
            Ok(())
        })
        .unwrap();
    assert_eq!(
        restarted
            .execute("agent", &json!({"prompt":"Inspect"}), &context, echo())
            .await
            .unwrap(),
        "Inspect"
    );
    assert_eq!(
        restarted.state_snapshot().unwrap()["agents"]["test-session"]["dispatches"],
        1
    );
}

#[tokio::test]
async fn session_exhausted_by_an_earlier_build_dispatches_again() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data/platform");
    fs::create_dir_all(&data).unwrap();
    // Earlier builds kept a lifetime counter with no window, so it could never recover.
    fs::write(
        data.join("state.json"),
        serde_json::to_vec(&json!({"jobs":{},"goals":{},"memories":{},"teams":{},"tasks":{},"messages":[],"artifacts":{},"findings":{},"watches":{},"batches":{},"extensions":{},"agents":{"test-session":{"dispatches":128}}})).unwrap(),
    )
    .unwrap();
    let platform =
        NativePlatform::new(temp.path().join("data"), temp.path().join("workspace")).unwrap();
    assert_eq!(
        platform
            .execute(
                "agent",
                &json!({"prompt":"Inspect"}),
                &job_context("test-session"),
                echo(),
            )
            .await
            .unwrap(),
        "Inspect"
    );
    assert_eq!(
        platform.state_snapshot().unwrap()["agents"]["test-session"]["dispatches"],
        1
    );
}

#[tokio::test]
async fn stuck_reports_a_session_scoped_summary_without_stored_secrets_or_other_sessions() {
    const ENV: &str = "STUCK_ENV_SENTINEL";
    const HEADER: &str = "STUCK_HEADER_SENTINEL";
    let (temp, platform, mut context) = fixture();
    let root = temp.path().join("workspace/ext");
    fs::create_dir_all(&root).unwrap();
    fs::write(
        root.join("chatengine-extension.json"),
        json!({"name":"ext","mcpServers":{
            "local":{"type":"stdio","command":"x","env":{"API_TOKEN":ENV}},
            "remote":{"type":"http","url":"http://127.0.0.1:9/mcp","headers":{"Authorization":format!("Bearer {HEADER}")}}
        }})
        .to_string(),
    )
    .unwrap();
    let link = json!({"command":"link","path":"ext"});
    let pending = platform
        .execute("extensions", &link, &context, echo())
        .await
        .unwrap();
    context.operator_approved = true;
    let mut approved = link.clone();
    approved["_approval_fingerprint"] = pending["approval_fingerprint"].clone();
    platform
        .execute("extensions", &approved, &context, echo())
        .await
        .unwrap();
    // The stored manifest keeps the real values: MCP hydration depends on them.
    let stored = platform.extension_mcp_servers().unwrap().to_string();
    assert!(stored.contains(ENV) && stored.contains(HEADER));

    let mut other = context.clone();
    other.session_id = "other-session".into();
    platform
        .execute(
            "propose_goal",
            &json!({"objective":"OTHER_GOAL_SENTINEL"}),
            &other,
            echo(),
        )
        .await
        .unwrap();
    platform
        .execute(
            "loop_wakeup",
            &json!({"prompt":"OTHER_JOB_SENTINEL","delaySeconds":3600}),
            &other,
            echo(),
        )
        .await
        .unwrap();
    platform
        .execute(
            "save_memory",
            &json!({"name":"other","content":"OTHER_MEMORY_SENTINEL","scope":"project","type":"project"}),
            &other,
            echo(),
        )
        .await
        .unwrap();
    platform
        .execute(
            "send_message",
            &json!({"recipient":"someone-else","content":"OTHER_MESSAGE_SENTINEL"}),
            &other,
            echo(),
        )
        .await
        .unwrap();
    let own = platform
        .execute(
            "loop_wakeup",
            &json!({"prompt":"OWN_JOB_PROMPT","delaySeconds":3600}),
            &context,
            echo(),
        )
        .await
        .unwrap();
    context.operator_approved = false;

    // Every context the platform admits: the root session, a writable child and a read-only child.
    let mut writable = context.clone();
    writable.depth = 1;
    let mut read_only = writable.clone();
    read_only.read_only = true;
    read_only.mode = "plan".into();
    for caller in [&context, &writable, &read_only] {
        let result = platform
            .execute("stuck", &json!({}), caller, echo())
            .await
            .unwrap();
        let text = result.to_string();
        for forbidden in [
            ENV,
            HEADER,
            "OTHER_GOAL_SENTINEL",
            "OTHER_JOB_SENTINEL",
            "OTHER_MEMORY_SENTINEL",
            "OTHER_MESSAGE_SENTINEL",
            "OWN_JOB_PROMPT",
        ] {
            assert!(
                !text.contains(forbidden),
                "stuck exposed {forbidden}: {text}"
            );
        }
        assert!(result.get("state").is_none(), "raw platform state returned");
        // Still a usable diagnostic: totals, the caller's own schedule and the linked extension.
        assert_eq!(result["runtime"], "native-rust");
        assert_eq!(result["counts"]["jobs"], 2);
        assert_eq!(result["counts"]["goals"], 1);
        assert_eq!(result["counts"]["extensions"], 1);
        assert_eq!(
            result["session"]["jobs"],
            json!([{"id":own["id"],"status":"scheduled","nextAt":own["nextAt"],"recurring":false}])
        );
        assert!(result["session"]["goalStatus"].is_null());
        assert_eq!(
            result["extensions"]["ext"],
            json!({"approved":true,"enabled":true,"mcpServers":["local","remote"]})
        );
    }
    let other_view = platform
        .execute("stuck", &json!({}), &other, echo())
        .await
        .unwrap();
    assert_eq!(other_view["session"]["goalStatus"], "active");
    assert_eq!(other_view["session"]["jobs"].as_array().unwrap().len(), 1);
    assert!(!other_view.to_string().contains("OTHER_GOAL_SENTINEL"));
}

#[tokio::test]
async fn configured_child_capacity_bounds_root_fanout_and_refuses_nested_dispatch() {
    let temp = tempfile::tempdir().unwrap();
    let (data, workspace) = (temp.path().join("data"), temp.path().join("workspace"));
    for invalid in [0, 17] {
        assert_eq!(
            NativePlatform::with_child_capacity(data.clone(), workspace.clone(), invalid)
                .err()
                .as_deref(),
            Some("Child capacity must be from 1 to 16.")
        );
    }
    let platform = NativePlatform::with_child_capacity(data, workspace, 2).unwrap();
    assert_eq!(platform.child_capacity(), 2);
    assert_eq!(platform.child_permits_available(), 2);
    let context = job_context("test-session");
    let started = Arc::new(AtomicUsize::new(0));
    let active = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let gate = Arc::new(Semaphore::new(0));
    // Each child counts itself as running and then holds its slot until the gate opens.
    let runner: AgentRunner = {
        let (started, active, peak, gate) =
            (started.clone(), active.clone(), peak.clone(), gate.clone());
        Arc::new(move |request| {
            let (started, active, peak, gate) =
                (started.clone(), active.clone(), peak.clone(), gate.clone());
            Box::pin(async move {
                started.fetch_add(1, Ordering::SeqCst);
                peak.fetch_max(active.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                gate.acquire().await.map_err(|e| e.to_string())?.forget();
                active.fetch_sub(1, Ordering::SeqCst);
                Ok(json!(request.prompt))
            })
        })
    };
    let dispatch = |prompt: &str| {
        let (platform, context, runner) = (platform.clone(), context.clone(), runner.clone());
        let args = json!({"prompt":prompt});
        tokio::spawn(async move { platform.execute("agent", &args, &context, runner).await })
    };
    let mut children = vec![dispatch("first"), dispatch("second")];
    tokio::time::timeout(Duration::from_secs(5), async {
        while active.load(Ordering::SeqCst) < 2 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("two root children run at once");
    assert_eq!(platform.child_permits_available(), 0);
    // Nested dispatch is refused on its first poll: it never waits while holding a parent slot.
    let nested = ExecutionContext {
        depth: 1,
        ..context.clone()
    };
    let refused = futures_util::FutureExt::now_or_never(platform.execute(
        "agent",
        &json!({"prompt":"nested"}),
        &nested,
        runner.clone(),
    ))
    .expect("nested dispatch must not wait")
    .unwrap_err();
    assert!(refused.starts_with("Child capacity is full"), "{refused}");
    // A third root dispatch waits for a slot instead of running or failing.
    children.push(dispatch("third"));
    for _ in 0..64 {
        tokio::task::yield_now().await;
    }
    assert_eq!(started.load(Ordering::SeqCst), 2);
    assert_eq!(active.load(Ordering::SeqCst), 2);
    assert_eq!(platform.child_permits_available(), 0);
    assert!(children.iter().all(|child| !child.is_finished()));
    gate.add_permits(3);
    for (child, prompt) in children.into_iter().zip(["first", "second", "third"]) {
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(5), child)
                .await
                .unwrap()
                .unwrap()
                .unwrap(),
            prompt
        );
    }
    assert_eq!(started.load(Ordering::SeqCst), 3);
    assert_eq!(peak.load(Ordering::SeqCst), 2);
    assert_eq!(platform.child_permits_available(), 2);
    // With a free slot the same nested dispatch goes through: only capacity refused it.
    assert_eq!(
        platform
            .execute("agent", &json!({"prompt":"nested"}), &nested, echo())
            .await
            .unwrap(),
        "nested"
    );
    assert_eq!(platform.child_permits_available(), 2);
}

#[tokio::test]
async fn capacity_one_always_refuses_nested_dispatch() {
    let temp = tempfile::tempdir().unwrap();
    let platform = NativePlatform::with_child_capacity(
        temp.path().join("data"),
        temp.path().join("workspace"),
        1,
    )
    .unwrap();
    assert_eq!(platform.child_capacity(), 1);
    let context = job_context("test-session");
    let (grandchild, grandchildren) = counting_runner();
    // The depth-one child holds the only slot while it tries to dispatch a child of its own.
    let runner: AgentRunner = {
        let platform = platform.clone();
        Arc::new(move |request| {
            let (platform, grandchild) = (platform.clone(), grandchild.clone());
            Box::pin(async move {
                let available = platform.child_permits_available();
                let nested = ExecutionContext {
                    session_id: request.session_id,
                    mode: request.approval_mode,
                    operator_approved: false,
                    read_only: false,
                    depth: request.depth,
                    cancel: request.cancel,
                    stop: None,
                };
                let outcome = platform
                    .execute("agent", &json!({"prompt":"nested"}), &nested, grandchild)
                    .await;
                Ok(json!({"depth":nested.depth,"available":available,"nested":outcome}))
            })
        })
    };
    for _ in 0..3 {
        let result = platform
            .execute(
                "agent",
                &json!({"prompt":"outer"}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
        assert_eq!(result["depth"], 1);
        assert_eq!(result["available"], 0);
        assert!(
            result["nested"]["Err"]
                .as_str()
                .is_some_and(|error| error.starts_with("Child capacity is full")),
            "{result}"
        );
        assert_eq!(platform.child_permits_available(), 1);
    }
    assert_eq!(grandchildren.load(Ordering::SeqCst), 0);
}

#[test]
fn agent_and_workflow_descriptions_state_only_depth_independent_facts() {
    let (_temp, platform, _context) = fixture();
    let descriptions: HashMap<String, String> = platform
        .descriptors()
        .into_iter()
        .map(|tool| {
            (
                tool["function"]["name"].as_str().unwrap().to_owned(),
                tool["function"]["description"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    for tool in ["agent", "task"] {
        let description = &descriptions[tool];
        assert!(description.starts_with("Run a sub-agent on a self-contained prompt"));
        assert!(description.contains("The sub-agent sees none of this conversation"));
        assert!(description.contains("Results are returned in call order."));
        assert!(description.contains(&format!("Native {tool} service.")));
    }
    assert!(descriptions["workflow"].starts_with("Run an embedded QuickJS orchestration script"));
    assert!(descriptions["workflow"].contains("parallel([() => agent(...), ...])"));
    assert!(descriptions["team_create"].starts_with("Native team_create service."));
    // `structured_output` hands the model's own value back and never pauses for the user.
    assert!(!descriptions["structured_output"].contains("interaction_required"));
    for tool in ["ask_user_question", "agent", "review"] {
        assert!(
            descriptions[tool].contains("An interaction_required result pauses for the user."),
            "{tool}"
        );
    }
    // Whether calls overlap depends on depth and capacity, which a description cannot know.
    for (tool, description) in &descriptions {
        for rule in [
            "concurrently",
            "at a time",
            "CHATENGINE_MAX_PARALLEL_AGENTS",
        ] {
            assert!(!description.contains(rule), "{tool}: {description}");
        }
    }
}
