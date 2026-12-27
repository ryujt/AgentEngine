//! Embedded QuickJS workflows: asynchronous native callbacks, no Node executable.
use crate::platform::{AgentRunner, ExecutionContext, NativePlatform, atomic_json, contained};
use futures_util::future::BoxFuture;
use rquickjs::{
    AsyncContext, AsyncRuntime, CatchResultExt, Promise, async_with,
    prelude::{Async, Func},
};
use serde_json::{Value, json};
use std::{
    fs,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use uuid::Uuid;

struct Journal {
    file: std::path::PathBuf,
    state: Mutex<Value>,
    previous: Vec<Value>,
    position: AtomicUsize,
    reusable: AtomicBool,
    spent: AtomicU64,
    usage_known: AtomicBool,
}
impl Journal {
    fn event(&self, index: usize, request: &Value, result: &Value) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Workflow journal lock failed")?;
        let entries = state["entries"]
            .as_array_mut()
            .ok_or("Invalid journal entries")?;
        while entries.len() <= index {
            entries.push(Value::Null);
        }
        entries[index] = json!({"request":request,"result":result});
        state["spent"] = if self.usage_known.load(Ordering::SeqCst) {
            json!(self.spent.load(Ordering::SeqCst))
        } else {
            Value::Null
        };
        atomic_json(&self.file, &state)
    }
}

pub fn run(
    platform: NativePlatform,
    args: Value,
    context: ExecutionContext,
    runner: AgentRunner,
    nesting: u8,
) -> BoxFuture<'static, Result<Value, String>> {
    Box::pin(async move {
        if nesting > 1 {
            return Err("Saved workflow nesting is limited to one level.".into());
        }
        let input = args.get("args").cloned().unwrap_or_else(|| json!({}));
        let run_id = Uuid::new_v4().to_string();
        let directory = platform.data_dir().join("workflows");
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let previous = if let Some(id) = args["resumeFromRunId"].as_str() {
            Uuid::parse_str(id).map_err(|_| "Invalid workflow run ID")?;
            let file = directory.join(format!("{id}.json"));
            let state: Value = serde_json::from_slice(
                &fs::read(file).map_err(|_| "Resume journal is unavailable")?,
            )
            .map_err(|e| e.to_string())?;
            if state["args"] != input {
                return Err("Resume args must match the previous run.".into());
            }
            if state["status"] == "running" && state["pid"] == std::process::id() {
                return Err("Cannot resume a running workflow.".into());
            }
            Some(state)
        } else {
            None
        };
        let source = if let Some(source) = args["script"].as_str() {
            source.to_owned()
        } else if let Some(file) = args["scriptPath"].as_str() {
            let input = std::path::PathBuf::from(file);
            let file = if input.is_absolute() {
                input
            } else {
                platform.workspace().join(input)
            }
            .canonicalize()
            .map_err(|e| e.to_string())?;
            let saved = [
                platform.workspace().join(".qwen/workflows"),
                platform.workspace().join(".chatengine/workflows"),
            ];
            let generated = directory.canonicalize().map_err(|e| e.to_string())?;
            if !file.starts_with(&generated)
                && !saved
                    .iter()
                    .any(|root| root.canonicalize().is_ok_and(|base| file.starts_with(base)))
            {
                return Err(
                    "Workflow scriptPath must be under saved or generated workflow roots.".into(),
                );
            }
            read_source(&file)?
        } else if let Some(name) = args["name"].as_str() {
            if name.is_empty()
                || name.len() > 41
                || !name.as_bytes()[0].is_ascii_alphabetic()
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            {
                return Err("Invalid saved workflow name.".into());
            }
            let file = contained(
                platform.workspace(),
                &format!(".chatengine/workflows/{name}.js"),
                true,
            )
            .or_else(|_| {
                contained(
                    platform.workspace(),
                    &format!(".qwen/workflows/{name}.js"),
                    true,
                )
            })?;
            read_source(&file)?
        } else if let Some(previous) = &previous {
            previous["source"]
                .as_str()
                .ok_or("Resume journal has no source")?
                .to_owned()
        } else {
            return Err("workflow requires script, scriptPath, name, or resumeFromRunId.".into());
        };
        if source.len() > 256 * 1024 {
            return Err("Workflow source exceeds 256 KiB.".into());
        }
        let (source, metadata) = strip_metadata(&source)?;
        let tokens = code_tokens(&source);
        if tokens.iter().any(|token| token == "import") {
            return Err("Workflow scripts cannot import modules.".into());
        }
        if tokens.iter().any(|token| token == "Date")
            || tokens.windows(2).any(|pair| pair == ["Math", "random"])
        {
            return Err("Date and Math.random are forbidden before workflow execution.".into());
        }
        let requested_budget = match args.get("tokenBudget") {
            Some(value) if !value.is_null() => Some(
                value
                    .as_u64()
                    .filter(|value| *value > 0 && *value <= 1_000_000_000)
                    .ok_or("Workflow budget must be a positive integer at most one billion")?,
            ),
            _ => None,
        };
        let previous_budget = previous
            .as_ref()
            .and_then(|state| state["budgetTotal"].as_u64());
        let token_budget = match (previous_budget, requested_budget) {
            (Some(before), Some(requested)) if requested > before => {
                return Err("A resumed workflow cannot raise its recorded token cap.".into());
            }
            (Some(before), Some(requested)) => Some(before.min(requested)),
            (Some(before), None) => Some(before),
            (None, requested) => requested,
        };
        let previous_spent = previous
            .as_ref()
            .and_then(|state| state["spent"].as_u64())
            .unwrap_or(0);
        let previous_known = previous
            .as_ref()
            .is_none_or(|state| state["spent"].as_u64().is_some());
        let initial = json!({"runId":run_id,"pid":std::process::id(),"source":source,"metadata":metadata,"args":input,"entries":[],"status":"running","parentRun":args["resumeFromRunId"],"session_id":context.session_id,"budgetTotal":token_budget,"spent":if previous_known{Some(previous_spent)}else{None}});
        let journal = Arc::new(Journal {
            file: directory.join(format!("{run_id}.json")),
            state: Mutex::new(initial),
            previous: previous
                .as_ref()
                .and_then(|v| v["entries"].as_array())
                .cloned()
                .unwrap_or_default(),
            position: AtomicUsize::new(0),
            reusable: AtomicBool::new(previous.is_some()),
            spent: AtomicU64::new(previous_spent),
            usage_known: AtomicBool::new(previous_known),
        });
        atomic_json(
            &journal.file,
            &*journal.state.lock().map_err(|_| "Journal lock failed")?,
        )?;
        fs::write(directory.join(format!("{run_id}.js")), &source).map_err(|e| e.to_string())?;
        let runtime = AsyncRuntime::new().map_err(|e| e.to_string())?;
        runtime.set_memory_limit(64 * 1024 * 1024).await;
        runtime.set_max_stack_size(1024 * 1024).await;
        let deadline = Instant::now()
            + Duration::from_secs(
                args["timeoutSeconds"]
                    .as_u64()
                    .unwrap_or(1800)
                    .clamp(1, 1800),
            );
        // Script code runs synchronously inside this future's poll, so the request's timeout and
        // disconnect branches cannot preempt it and `cancel` is only cancelled once they have
        // run. The handler therefore asks the request itself whether it is over.
        let interrupted = context.cancel.clone();
        let stop = context.stop.clone();
        runtime
            .set_interrupt_handler(Some(Box::new(move || {
                interrupted.is_cancelled()
                    || Instant::now() > deadline
                    || stop.as_ref().is_some_and(|stopped| stopped())
            })))
            .await;
        let js = AsyncContext::full(&runtime)
            .await
            .map_err(|e| e.to_string())?;
        let agent_platform = platform.clone();
        let agent_context = context.clone();
        let agent_runner = runner.clone();
        let agent_journal = journal.clone();
        let nested_platform = platform.clone();
        let nested_context = context.clone();
        let nested_runner = runner.clone();
        let nested_journal = journal.clone();
        let budget_journal = journal.clone();
        let bootstrap = format!(
            "const __input = {}; const __budgetTotal = {};",
            input,
            token_budget.map_or("null".into(), |n| n.to_string())
        );
        let executable = format!(
            "{bootstrap}\n{BOOTSTRAP}\n(async()=>{{\n{source}\n}})().then(result=>JSON.stringify({{result:result===undefined?null:result,events:__events}}))"
        );
        let execution = async_with!(js => |ctx| {
            ctx.globals().set("__nativeAgent",Func::from(Async(move |encoded:String| {
                let platform=agent_platform.clone();let context=agent_context.clone();let runner=agent_runner.clone();let journal=agent_journal.clone();
                async move {
                    let result:Result<Value,String>=async {
                        let request:Value=serde_json::from_str(&encoded).map_err(|e|e.to_string())?;
                        if token_budget.is_some_and(|total|journal.usage_known.load(Ordering::SeqCst)&&journal.spent.load(Ordering::SeqCst)>=total){return Err("Workflow token budget reached.".into());}
                        let index=journal.position.fetch_add(1,Ordering::SeqCst);if index>=128{return Err("Workflow dispatch cap (128) reached.".into());}
                        if journal.reusable.load(Ordering::SeqCst) {
                            if journal.previous.get(index).is_some_and(|old|old["request"]==request&&old["result"]["state"]=="pending"){return Err("Workflow checkpoint has an uncertain in-flight call; automatic replay is refused.".into());}
                            if let Some(cached)=journal.previous.get(index).filter(|old|old["request"]==request&&old["result"]["ok"]==true) { journal.event(index,&request,&cached["result"])?;return Ok(cached["result"].clone()); }
                            journal.reusable.store(false,Ordering::SeqCst);
                        }
                        journal.event(index,&request,&json!({"state":"pending"}))?;
                        let result=platform.invoke_agent(&request,&context,runner).await;
                        let record=match result {Ok(value)=>{if let Some(usage)=value.get("_chatengine_usage"){if let Some(tokens)=usage_tokens(usage){journal.spent.fetch_add(tokens,Ordering::SeqCst);}else{journal.usage_known.store(false,Ordering::SeqCst);}json!({"ok":true,"value":value["value"]})}else{journal.usage_known.store(false,Ordering::SeqCst);json!({"ok":true,"value":value})}},Err(error)=>{journal.usage_known.store(false,Ordering::SeqCst);json!({"ok":false,"error":error})}};
                        journal.event(index,&request,&record)?;Ok(record)
                    }.await;
                    Ok::<String,rquickjs::Error>(match result{Ok(value)=>value.to_string(),Err(error)=>json!({"fatal":error}).to_string()})
                }
            }))).map_err(|e|e.to_string())?;
            ctx.globals().set("__nativeWorkflow",Func::from(Async(move |encoded:String| {
                let platform=nested_platform.clone();let context=nested_context.clone();let runner=nested_runner.clone();let journal=nested_journal.clone();
                async move {
                    let result:Result<Value,String>=async{
                        let request:Value=serde_json::from_str(&encoded).map_err(|e|e.to_string())?;let mut args=request.clone();let mut previous_child_spent=Some(0u64);
                        let index=journal.position.fetch_add(1,Ordering::SeqCst);if index>=128{return Err("Workflow dispatch cap (128) reached.".into());}
                        if journal.reusable.load(Ordering::SeqCst){
                            if let Some(previous)=journal.previous.get(index).filter(|old|old["request"]==request){
                                if previous["result"]["state"]=="pending"{return Err("Nested workflow checkpoint is uncertain; automatic replay is refused.".into());}
                                if let Some(id)=previous["result"]["childRunId"].as_str(){args["resumeFromRunId"]=json!(id);previous_child_spent=previous["result"]["childSpent"].as_u64();}else{journal.reusable.store(false,Ordering::SeqCst);}
                            }else{journal.reusable.store(false,Ordering::SeqCst);}
                        }
                        if let Some(total)=token_budget{let spent=journal.spent.load(Ordering::SeqCst);if journal.usage_known.load(Ordering::SeqCst)&&spent>=total{return Err("Workflow token budget reached.".into());}args["tokenBudget"]=json!(previous_child_spent.unwrap_or(0).saturating_add(total.saturating_sub(spent)));}
                        journal.event(index,&request,&json!({"state":"pending"}))?;
                        let child=run(platform,args,context,runner,nesting+1).await;
                        let result=match child{Ok(value)=>{if let (Some(tokens),Some(before))=(value["spent"].as_u64(),previous_child_spent){let delta=tokens.checked_sub(before).ok_or("Nested workflow token ledger moved backwards")?;journal.spent.fetch_add(delta,Ordering::SeqCst);}else{journal.usage_known.store(false,Ordering::SeqCst);}json!({"ok":true,"value":value["result"],"childRunId":value["runId"],"childSpent":value["spent"]})},Err(error)=>json!({"fatal":error})};
                        journal.event(index,&request,&result)?;Ok(result)
                    }.await;
                    Ok::<String,rquickjs::Error>(match result{Ok(value)=>value.to_string(),Err(error)=>json!({"fatal":error}).to_string()})
                }
            }))).map_err(|e|e.to_string())?;
            ctx.globals().set("__nativeSpent",Func::from(move ||if budget_journal.usage_known.load(Ordering::SeqCst){Some(budget_journal.spent.load(Ordering::SeqCst) as f64)}else{None})).map_err(|e|e.to_string())?;
            let promise=ctx.eval::<Promise,_>(executable).catch(&ctx).map_err(|e|e.to_string())?;
            promise.into_future::<String>().await.catch(&ctx).map_err(|e|e.to_string())
        });
        let result = tokio::select! {_=context.cancel.cancelled()=>Err("Workflow cancelled.".into()),v=tokio::time::timeout(Duration::from_secs(1801),execution)=>v.map_err(|_|"Workflow timed out.".to_string())?};
        let mut state = journal.state.lock().map_err(|_| "Journal lock failed")?;
        state["status"] = json!(if result.is_ok() {
            "completed"
        } else {
            "failed"
        });
        state["error"] = json!(result.as_ref().err());
        let spent = if journal.usage_known.load(Ordering::SeqCst) {
            json!(journal.spent.load(Ordering::SeqCst))
        } else {
            Value::Null
        };
        state["spent"] = spent.clone();
        atomic_json(&journal.file, &state)?;
        let body: Value = serde_json::from_str(&result?).map_err(|e| e.to_string())?;
        Ok(
            json!({"runId":run_id,"journalPath":journal.file,"scriptPath":directory.join(format!("{run_id}.js")),"state":"completed","result":body["result"],"value":body["result"],"events":body["events"],"dispatches":journal.position.load(Ordering::SeqCst),"calls":journal.position.load(Ordering::SeqCst),"spent":spent,"budget":{"total":token_budget,"spent":spent,"usageKnown":journal.usage_known.load(Ordering::SeqCst),"remaining":if journal.usage_known.load(Ordering::SeqCst){token_budget.map(|total|total.saturating_sub(journal.spent.load(Ordering::SeqCst)))}else{None}},"runtime":"embedded-quickjs"}),
        )
    })
}

const BOOTSTRAP: &str = r#"
const __events=[];
const __agentHost=__nativeAgent, __workflowHost=__nativeWorkflow, __spentHost=__nativeSpent;
delete globalThis.__nativeAgent;delete globalThis.__nativeWorkflow;delete globalThis.__nativeSpent;
const args=__input;
const budget=Object.freeze({total:__budgetTotal,spent:()=>__spentHost(),remaining:()=>{const spent=__spentHost();return spent===null?null:__budgetTotal===null?Infinity:Math.max(0,__budgetTotal-spent);}});
const phase=title=>{if(typeof title!=='string')throw Error('phase title must be a string');__events.push({type:'phase',title});};
const log=message=>{if(__events.length>=2048)throw Error('workflow event cap reached');__events.push({type:'log',message:String(message)});};
const __fatal=message=>{const error=Error(message);error.fatal=true;return error;};
const __unwrap=encoded=>{const r=JSON.parse(encoded);if(r.fatal)throw __fatal(r.fatal);if(!r.ok){log('agent failed: '+r.error);return null;}return r.value;};
const agent=async(prompt,options={})=>{
 if(typeof prompt!=='string'||!prompt.trim()||!options||typeof options!=='object'||Array.isArray(options))throw Error('Invalid agent arguments');
 if(budget.total!==null&&budget.remaining()!==null&&budget.remaining()<=0)throw __fatal('Workflow token budget reached');
 if(options.isolation==='remote')throw Error('Remote isolation is unavailable');
 if(options.isolation&&options.workingDir)throw Error('isolation and workingDir are mutually exclusive');
 if(options.phase)phase(options.phase);
 return __unwrap(await __agentHost(JSON.stringify({...options,prompt,working_dir:options.workingDir,read_only:options.read_only===undefined?true:options.read_only})));
};
const parallel=async thunks=>{
 if(!Array.isArray(thunks)||thunks.length>4096||thunks.some(t=>typeof t!=='function'))throw Error('parallel requires up to 4096 thunks');
 return Promise.all(thunks.map(async thunk=>{try{return await thunk();}catch(error){if(error.fatal)throw error;log('slot failed: '+error.message);return null;}}));
};
const pipeline=async(items,...stages)=>{
 if(!Array.isArray(items)||items.length>4096||!stages.length||stages.length>4096||stages.some(t=>typeof t!=='function'))throw Error('Invalid pipeline arguments');
 return parallel(items.map(item=>async()=>{let value=item;for(const stage of stages){value=await stage(value,item);if(value===null)return null;}return value;}));
};
const workflow=async(nameOrRef,input,options={})=>{const request=typeof nameOrRef==='string'?{name:nameOrRef}:nameOrRef;if(!request||typeof request!=='object')throw Error('Invalid nested workflow');return __unwrap(await __workflowHost(JSON.stringify({...request,args:input,stepId:options.stepId})));};
const __forbidden=()=>{throw Error('Date and Math.random are forbidden in deterministic workflows');};
globalThis.Date=new Proxy(function(){},{apply:__forbidden,construct:__forbidden,get:__forbidden});
Math.random=__forbidden;Object.freeze(Math);
"#;

fn usage_tokens(usage: &Value) -> Option<u64> {
    if let Some(total) = usage["total_tokens"].as_u64() {
        return Some(total);
    }
    let input = usage["input_tokens"]
        .as_u64()
        .or_else(|| usage["prompt_tokens"].as_u64())?;
    let output = usage["output_tokens"]
        .as_u64()
        .or_else(|| usage["completion_tokens"].as_u64())?;
    input.checked_add(output)
}
fn read_source(path: &std::path::Path) -> Result<String, String> {
    use std::io::Read;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    if !file
        .metadata()
        .is_ok_and(|info| info.is_file() && info.len() <= 256 * 1024)
    {
        return Err("Workflow source must be a regular file of at most 256 KiB.".into());
    }
    let mut bytes = vec![];
    file.take(256 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 256 * 1024 {
        return Err("Workflow source exceeds 256 KiB.".into());
    }
    String::from_utf8(bytes).map_err(|_| "Workflow source must be UTF-8.".into())
}
fn strip_metadata(source: &str) -> Result<(String, Option<String>), String> {
    let source = source.trim_start();
    let Some(rest) = source.strip_prefix("export const meta") else {
        return Ok((source.into(), None));
    };
    let rest = rest
        .trim_start()
        .strip_prefix('=')
        .ok_or("Invalid workflow metadata")?
        .trim_start();
    if !rest.starts_with('{') {
        return Err("Workflow metadata must be a literal object.".into());
    }
    let bytes = rest.as_bytes();
    let mut depth = 0;
    let mut quote = 0;
    let mut escape = false;
    for (i, &b) in bytes.iter().enumerate() {
        if quote != 0 {
            if escape {
                escape = false;
            } else if b == b'\\' {
                escape = true;
            } else if b == quote {
                quote = 0;
            }
            continue;
        }
        if b == b'\'' || b == b'"' {
            quote = b;
            continue;
        }
        if matches!(b, b'(' | b')' | b'`' | b'=' | b';' | b'+') {
            return Err("Workflow metadata must contain only literal data.".into());
        }
        if b == b'{' || b == b'[' {
            depth += 1;
        } else if b == b'}' || b == b']' {
            depth -= 1;
            if depth == 0 {
                let metadata = rest[..=i].to_owned();
                let source = rest[i + 1..]
                    .trim_start()
                    .strip_prefix(';')
                    .unwrap_or(rest[i + 1..].trim_start())
                    .to_owned();
                return Ok((source, Some(metadata)));
            }
        }
    }
    Err("Unterminated workflow metadata.".into())
}
fn code_tokens(source: &str) -> Vec<String> {
    // Deliberately iterative. Template nesting is controlled by the script author, and one
    // native stack frame per `${` overflowed the thread stack, which aborts the whole process,
    // well inside the 256 KiB source limit. The nesting lives on the heap instead.
    enum Frame {
        /// Template literal text, up to its closing backtick.
        Template,
        /// A `${ ... }` expression and its count of unclosed braces.
        Expression(usize),
    }
    let chars = source.chars().collect::<Vec<_>>();
    let mut frames: Vec<Frame> = vec![];
    let mut out = vec![];
    let mut index = 0;
    while index < chars.len() {
        let c = chars[index];
        if matches!(frames.last(), Some(Frame::Template)) {
            if c == '\\' {
                index += 2;
            } else if c == '`' {
                index += 1;
                frames.pop();
            } else if c == '$' && chars.get(index + 1) == Some(&'{') {
                index += 2;
                frames.push(Frame::Expression(1));
            } else {
                index += 1;
            }
            continue;
        }
        if c == '\'' || c == '"' {
            let quote = c;
            index += 1;
            while index < chars.len() {
                if chars[index] == '\\' {
                    index += 2;
                    continue;
                }
                if chars[index] == quote {
                    index += 1;
                    break;
                }
                index += 1;
            }
            continue;
        }
        if c == '`' {
            index += 1;
            frames.push(Frame::Template);
            continue;
        }
        if c == '/' && chars.get(index + 1) == Some(&'/') {
            while index < chars.len() && chars[index] != '\n' {
                index += 1;
            }
            continue;
        }
        if c == '/' && chars.get(index + 1) == Some(&'*') {
            index += 2;
            while index + 1 < chars.len() && !(chars[index] == '*' && chars[index + 1] == '/') {
                index += 1;
            }
            index += 2;
            continue;
        }
        if let Some(Frame::Expression(braces)) = frames.last_mut() {
            if c == '{' {
                *braces += 1;
            } else if c == '}' {
                *braces -= 1;
                if *braces == 0 {
                    index += 1;
                    frames.pop();
                    continue;
                }
            }
        }
        if c.is_ascii_alphabetic() || c == '_' || c == '$' {
            let start = index;
            index += 1;
            while index < chars.len()
                && (chars[index].is_ascii_alphanumeric()
                    || chars[index] == '_'
                    || chars[index] == '$')
            {
                index += 1;
            }
            out.push(chars[start..index].iter().collect());
        } else {
            index += 1;
        }
    }
    out
}
