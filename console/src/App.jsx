import { useEffect, useRef, useState } from "react";
import { McpSettings, InteractionPrompt } from "./RuntimeControls.jsx";
import SmartMarkdown from "./SmartMarkdown.jsx";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  Code2,
  Copy,
  FileCode2,
  FlaskConical,
  KeyRound,
  LoaderCircle,
  Menu,
  MessageSquare,
  Plus,
  RotateCw,
  Save,
  Server,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import { apiFetch, consumeEventStream, normalizeBaseUrl } from "./lib/api.js";
import {
  applyEnvelope,
  createAssistant,
  currentActivity,
  toolSummary,
} from "./lib/chat.js";
import { editableSettings, settingsPayload } from "./lib/settings.js";
import {
  BACKENDS,
  DEFAULT_BACKEND,
  backendLabel as labelOf,
  initialBackend,
} from "./lib/backends.js";
const MODES = {
  default: "기본",
  "auto-edit": "편집 자동 승인",
  yolo: "모든 작업 자동 승인",
  plan: "계획만 작성",
};
function readStorage(storage, key, fallback = "") {
  try {
    return storage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}
function writeStorage(storage, key, value) {
  try {
    if (value) storage.setItem(key, value);
    else storage.removeItem(key);
  } catch {
    /* The console also works when storage is disabled. */
  }
}
function localValue(key, fallback) {
  try {
    return readStorage(localStorage, key, fallback);
  } catch {
    return fallback;
  }
}
function sessionValue(key) {
  try {
    return readStorage(sessionStorage, key);
  } catch {
    return "";
  }
}
function formatTime(ms) {
  return ms < 1000 ? "1초 미만" : `${(ms / 1000).toFixed(1)}초`;
}
function tokenCount(usage) {
  return (
    usage?.total_tokens ??
    (usage?.input_tokens || 0) + (usage?.output_tokens || 0)
  );
}

function Logo({ small = false }) {
  return (
    <span className={`logo-mark ${small ? "small" : ""}`}>
      <Zap size={small ? 17 : 22} fill="currentColor" strokeWidth={1.5} />
    </span>
  );
}
function StatusIcon({ status }) {
  return status === "running" || status === "streaming" ? (
    <LoaderCircle size={14} className="spin" />
  ) : status === "failed" ? (
    <CircleAlert size={14} />
  ) : status === "cancelled" ? (
    <Square size={12} />
  ) : (
    <Check size={14} />
  );
}

function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <span className="process-elapsed">
      {seconds < 60
        ? `${seconds}초`
        : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`}
    </span>
  );
}

/** Open while live, closed afterwards, unless the user has chosen otherwise. */
function LiveDetails({ live, className, summary, children }) {
  const [choice, setChoice] = useState(null);
  const open = choice ?? live;
  return (
    <details className={className} open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          setChoice(!open);
        }}
      >
        {summary}
      </summary>
      {children}
    </details>
  );
}

/** Follows new output until the user scrolls up. */
function LivePre({ text, live }) {
  const ref = useRef(null);
  const following = useRef(true);
  useEffect(() => {
    if (live && following.current && ref.current)
      ref.current.scrollTop = ref.current.scrollHeight;
  }, [text, live]);
  return (
    <pre
      ref={ref}
      className={live ? "live" : undefined}
      onScroll={({ currentTarget: area }) => {
        following.current =
          area.scrollHeight - area.scrollTop - area.clientHeight < 24;
      }}
    >
      {text}
    </pre>
  );
}

function ProcessLog({ message }) {
  const [choice, setChoice] = useState(null);
  const isRunning = message.status === "streaming";
  const open = choice ?? isRunning;
  const activity = isRunning ? currentActivity(message) : null;
  const tools = message.processes.filter((item) => item.kind === "tool").length;
  return (
    <div className={`process-log ${open ? "expanded" : ""}`} aria-live="off">
      <button
        className="process-toggle"
        onClick={() => setChoice(!open)}
        aria-expanded={open}
      >
        <span className={`process-status ${message.status}`}>
          <StatusIcon status={message.status} />
        </span>
        <span>
          {isRunning
            ? activity.label
            : message.status === "cancelled"
              ? "실행 중지됨"
              : message.status === "failed"
                ? "실행 기록 확인"
                : "실행 완료"}
        </span>
        {activity?.detail && (
          <code className="process-detail">{activity.detail}</code>
        )}
        {isRunning && <Elapsed since={message.startedAt} />}
        <span className="process-count">
          {message.eventCount}개 이벤트{tools > 0 ? ` · 도구 ${tools}회` : ""}
        </span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      {open && (
        <div className="process-content">
          {message.requestId && (
            <div className="request-id">
              REQUEST <code>{message.requestId}</code>
            </div>
          )}
          <ol className="timeline">
            {message.processes.map((item) => (
              <li key={item.id} className={item.status}>
                <span className="timeline-dot">
                  <StatusIcon status={item.status} />
                </span>
                <div className="timeline-item">
                  {item.input || item.output ? (
                    <LiveDetails
                      live={
                        isRunning &&
                        (item.status === "running" || item.kind === "plan")
                      }
                      summary={
                        <>
                          {item.kind === "tool" ? (
                            <Terminal size={13} />
                          ) : (
                            <Workflow size={13} />
                          )}
                          <span>{item.title}</span>
                          {item.kind === "tool" && toolSummary(item) && (
                            <code className="process-detail">
                              {toolSummary(item)}
                            </code>
                          )}
                          <ChevronDown size={13} />
                        </>
                      }
                    >
                      {item.input && (
                        <div className="tool-detail">
                          <span>입력</span>
                          <LivePre
                            text={item.input}
                            live={item.status === "running"}
                          />
                        </div>
                      )}
                      {item.output && (
                        <div className="tool-detail">
                          <span>출력</span>
                          <LivePre
                            text={item.output}
                            live={item.status === "running"}
                          />
                        </div>
                      )}
                    </LiveDetails>
                  ) : (
                    <div className="timeline-title">{item.title}</div>
                  )}
                </div>
              </li>
            ))}
          </ol>
          {message.processes.length === 0 && (
            <div className="waiting-event">
              서버의 첫 이벤트를 기다리고 있습니다.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AssistantMessage({ message, onAnswer }) {
  const [copied, setCopied] = useState(false);
  const content = message.result || message.text;
  async function copy() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }
  return (
    <article className="assistant-message">
      <div className="message-heading">
        <Logo small />
        <strong>ChatEngine</strong>
        <span>Native Engine</span>
      </div>
      <div className="assistant-body">
        <ProcessLog message={message} />
        {(message.interactions || []).map(interaction => <InteractionPrompt key={interaction.id} interaction={interaction} onAnswer={onAnswer} />)}
        {message.thinking && (
          <div aria-live="off">
            <LiveDetails
              className="thinking"
              live={message.status === "streaming"}
              summary={
                <>
                  <Sparkles size={14} />
                  생각 과정
                  <ChevronDown size={14} />
                </>
              }
            >
              <LivePre
                text={message.thinking}
                live={message.status === "streaming"}
              />
            </LiveDetails>
          </div>
        )}
        {content && (
          <SmartMarkdown source={content} streaming={message.status === "streaming"} />
        )}
        {message.status === "streaming" && !content && (
          <div className="working-indicator">
            <span />
            <span />
            <span />
            <span className="sr-only">응답을 기다리고 있습니다.</span>
          </div>
        )}
        {message.error && (
          <div className="inline-error" role="alert">
            <CircleAlert size={16} />
            <span>{message.error}</span>
          </div>
        )}
        {message.status === "cancelled" && (
          <p className="cancelled-note">
            요청을 중지했습니다. 새로운 메시지로 대화를 이어갈 수 있습니다.
          </p>
        )}
        {message.status !== "streaming" && (
          <div className="message-footer">
            {content && (
              <button
                className="icon-button"
                title={copied ? "복사 완료" : "응답 복사"}
                aria-label={copied ? "복사 완료" : "응답 복사"}
                onClick={copy}
              >
                {copied ? <CheckCheck size={15} /> : <Copy size={15} />}
              </button>
            )}
            <span>
              {formatTime((message.endedAt || Date.now()) - message.startedAt)}
            </span>
            {tokenCount(message.usage) > 0 && (
              <span>· {tokenCount(message.usage).toLocaleString()} 토큰</span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

function SettingsPage({
  settings,
  setSettings,
  apiKeySet,
  setApiKeySet,
  baseUrl,
  token,
  tokenFor,
  setToken,
  backend,
  setBackend,
  customUrl,
  applyCustomUrl,
  health,
  reload,
  loading,
  connectionError,
  needsToken,
  onBack,
}) {
  const [key, setKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [tokenEdit, setTokenEdit] = useState(null);
  const [urlDraft, setUrlDraft] = useState(customUrl);
  let targetUrl = baseUrl;
  if (backend === "custom") {
    try {
      targetUrl = normalizeBaseUrl(urlDraft);
    } catch {
      targetUrl = "";
    }
  }
  const tokenDraft = tokenEdit?.url === targetUrl ? tokenEdit.value : tokenFor(targetUrl);
  const [form, setForm] = useState(() => editableSettings(settings));
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);
  const saveController = useRef(null);
  useEffect(() => {
    setForm(editableSettings(settings));
    setKey("");
    setClearKey(false);
  }, [settings, baseUrl]);
  useEffect(() => () => saveController.current?.abort(), [baseUrl, token]);
  const change = (name, value) => {
    setForm((current) => ({ ...current, [name]: value }));
    setNotice(null);
  };
  async function save(event) {
    event.preventDefault();
    if (!form.model.trim()) {
      setNotice({ type: "error", text: "모델 이름을 입력해 주세요." });
      return;
    }
    if (form.apiUrl.trim()) {
      try {
        normalizeBaseUrl(form.apiUrl.trim());
      } catch (error) {
        setNotice({ type: "error", text: `모델 API URL: ${error.message}` });
        return;
      }
    }
    const maxTurns = Number(form.maxTurns);
    const timeoutMs = Number(form.timeoutMs);
    if (
      !Number.isInteger(maxTurns) ||
      maxTurns < 1 ||
      maxTurns > 100 ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1000 ||
      timeoutMs > 3600000
    ) {
      setNotice({
        type: "error",
        text: "최대 턴 수는 1–100, 제한 시간은 1–3,600초로 설정해 주세요.",
      });
      return;
    }
    const controller = new AbortController();
    saveController.current = controller;
    setSaving(true);
    setNotice(null);
    const body = settingsPayload(form, { key, clearKey });
    try {
      const response = await apiFetch(baseUrl, "/api/settings", {
        token,
        method: "PATCH",
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const saved = await response.json();
      if (controller.signal.aborted) return;
      setSettings(saved);
      setApiKeySet(Boolean(saved.apiKeySet));
      setKey("");
      setClearKey(false);
      setNotice({
        type: "success",
        text: "설정을 저장했습니다. 다음 메시지부터 적용됩니다.",
      });
      reload();
    } catch (error) {
      if (error.status === 401) reload();
      else if (error.name !== "AbortError")
        setNotice({ type: "error", text: error.message });
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }
  function applyConnection(event) {
    event.preventDefault();
    try {
      if (backend === "custom") applyCustomUrl(urlDraft);
      setToken(targetUrl, tokenDraft.trim());
      reload();
      setNotice(null);
    } catch (error) {
      setNotice({ type: "error", text: error.message });
    }
  }
  return (
    <div className="settings-page">
      <button className="back-link" onClick={onBack}>
        <ArrowLeft size={15} />
        대화로 돌아가기
      </button>
      <div className="page-eyebrow">WORKSPACE SETTINGS</div>
      <h1>엔진 설정</h1>
      <p className="page-description">
        모델을 연결하고, ChatEngine의 실행 방식을 설정하세요.
      </p>
      {settings && <form onSubmit={save} className="settings-card">
        <div className="section-heading">
          <div className="section-icon">
            <Sparkles size={19} />
          </div>
          <div>
            <h2>모델 연결</h2>
            <p>선택한 {labelOf(backend)} 서버에 적용됩니다.</p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="provider">모델 제공자</label>
          <div className="select-wrap">
            <select
              id="provider"
              value={form.provider}
              onChange={(event) => change("provider", event.target.value)}
              disabled={loading}
            >
              <option value="openai">OpenAI 호환</option>
              <option value="ollama">Ollama</option>
            </select>
            <ChevronDown size={15} />
          </div>
          <p className="field-help">
            {form.provider === "ollama"
              ? "Ollama의 로컬 모델 서버에 연결합니다."
              : "OpenAI 호환 API를 제공하는 모델 서비스에 연결합니다."}
          </p>
        </div>
        <div className="field">
          <div className="label-row">
            <label htmlFor="apiKey">모델 API 키</label>
            <span className={`key-status ${apiKeySet ? "set" : ""}`}>
              <ShieldCheck size={12} />
              {apiKeySet ? "서버에 저장됨" : "등록되지 않음"}
            </span>
          </div>
          <input
            id="apiKey"
            type="password"
            autoComplete="new-password"
            value={key}
            disabled={loading || clearKey}
            onChange={(event) => {
              setKey(event.target.value);
              setNotice(null);
            }}
            placeholder={
              apiKeySet
                ? "새 키를 입력하면 기존 키가 변경됩니다"
                : "모델 제공자의 API 키를 입력하세요"
            }
          />
          <p className="field-help">
            빈칸으로 저장하면 기존 키를 유지합니다. 키는 브라우저에 저장하지
            않습니다.
          </p>
          {apiKeySet && (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(event) => {
                  setClearKey(event.target.checked);
                  setKey("");
                }}
              />
              저장된 모델 API 키 삭제
            </label>
          )}
        </div>
        <div className="field">
          <label htmlFor="apiUrl">모델 API URL</label>
          <input
            id="apiUrl"
            type="url"
            value={form.apiUrl}
            onChange={(event) => change("apiUrl", event.target.value)}
            placeholder={
              form.provider === "ollama"
                ? "http://localhost:11434"
                : "https://dashscope.aliyuncs.com/compatible-mode/v1"
            }
            disabled={loading}
          />
          <p className="field-help">
            {form.provider === "ollama"
              ? "Ollama 서버 URL을 입력하세요. /v1이 포함된 주소도 사용할 수 있습니다."
              : "OpenAI 호환 API의 기본 URL을 입력하세요."}
          </p>
        </div>
        <div className="field">
          <label htmlFor="model">모델 이름</label>
          <input
            id="model"
            value={form.model}
            onChange={(event) => change("model", event.target.value)}
            placeholder="qwen3-coder-plus"
            required
            disabled={loading}
            spellCheck={false}
          />
        </div>
        <div className="settings-divider" />
        <div className="section-heading compact">
          <div className="section-icon">
            <Workflow size={19} />
          </div>
          <div>
            <h2>실행 옵션</h2>
            <p>작업 범위와 실행 한도를 조정합니다.</p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="approvalMode">승인 모드</label>
          <div className="select-wrap">
            <select
              id="approvalMode"
              value={form.approvalMode}
              onChange={(event) => change("approvalMode", event.target.value)}
              disabled={loading}
            >
              {Object.entries(MODES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <ChevronDown size={15} />
          </div>
          <p className="field-help">
            {form.approvalMode === "default"
              ? "기본 승인 정책을 사용합니다. 대화형 승인이 필요한 작업은 서버에서 제한될 수 있습니다."
              : form.approvalMode === "yolo"
                ? "명령 실행을 포함한 모든 도구 사용을 자동 승인합니다."
                : form.approvalMode === "plan"
                  ? "변경 작업을 수행하지 않고 계획을 작성합니다."
                  : "파일 편집을 자동 승인하고 나머지는 기본 정책을 따릅니다."}
          </p>
        </div>
        <div className="field-grid">
          <div className="field">
            <label htmlFor="maxTurns">최대 턴 수</label>
            <div className="input-unit">
              <input
                id="maxTurns"
                type="number"
                min="1"
                max="100"
                step="1"
                value={form.maxTurns}
                disabled={loading}
                onChange={(event) => change("maxTurns", event.target.value)}
              />
              <span>턴</span>
            </div>
          </div>
          <div className="field">
            <label htmlFor="timeout">실행 제한 시간</label>
            <div className="input-unit">
              <input
                id="timeout"
                type="number"
                min="1"
                max="3600"
                step="1"
                value={Number(form.timeoutMs) / 1000}
                disabled={loading}
                onChange={(event) =>
                  change("timeoutMs", Number(event.target.value) * 1000)
                }
              />
              <span>초</span>
            </div>
          </div>
        </div>
        <div className="settings-actions">
          <span>
            <KeyRound size={13} />
            설정은 현재 서버에 저장됩니다
          </span>
          <button
            className="primary-button"
            type="submit"
            disabled={saving || loading || !settings}
          >
            {saving ? (
              <LoaderCircle className="spin" size={15} />
            ) : (
              <Save size={15} />
            )}
            {saving ? "저장 중" : "변경사항 저장"}
          </button>
        </div>
      </form>}
      {settings && <McpSettings settings={settings} baseUrl={baseUrl} token={token} onSaved={setSettings} />}
      <form
        className="settings-card connection-card"
        onSubmit={applyConnection}
      >
        <div className="section-heading">
          <div className="section-icon">
            <Server size={19} />
          </div>
          <div>
            <h2>콘솔 연결</h2>
            <p>Qwen Code와 Codex 서버를 같은 화면에서 사용할 수 있습니다.</p>
          </div>
          <span className={`connection-badge ${health ? "online" : ""}`}>
            <span />
            {health ? "연결됨" : loading ? "확인 중" : needsToken ? "인증 필요" : "연결 안 됨"}
          </span>
        </div>
        {connectionError && (
          <div className="inline-error" role="alert">
            <CircleAlert size={15} />
            {connectionError}
          </div>
        )}
        <div className="field">
          <label htmlFor="serverBackend">API 서버</label>
          <div className="select-wrap">
            <select
              id="serverBackend"
              value={backend}
              onChange={(event) => setBackend(event.target.value)}
            >
              {Object.entries(BACKENDS).map(([id, { label, url }]) => (
                <option key={id} value={id}>{label} · {url.replace(/^https?:\/\//, "")}</option>
              ))}
              <option value="custom">직접 입력</option>
            </select>
            <ChevronDown size={15} />
          </div>
        </div>
        {backend === "custom" && (
          <div className="field">
            <label htmlFor="customUrl">서버 주소</label>
            <input
              id="customUrl"
              type="url"
              required
              value={urlDraft}
              onChange={(event) => setUrlDraft(event.target.value)}
              placeholder="http://localhost:3002"
            />
          </div>
        )}
        <div className="field">
          <label htmlFor="serverToken">
            서버 액세스 토큰 <span className="optional">{needsToken ? "필수" : "선택"}</span>
          </label>
          <input
            id="serverToken"
            type="password"
            autoComplete="off"
            value={tokenDraft}
            onChange={(event) => setTokenEdit({ url: targetUrl, value: event.target.value })}
            placeholder="API 서버가 인증을 요구할 때 입력하세요"
          />
          <p className="field-help">
            {needsToken && backend !== "custom" ? (
              <>Docker로 실행한 서버는 <code>{backend === "qwen" ? "qwen-code" : "codex"}/.env.docker</code>의 <code>CHATENGINE_API_TOKEN</code> 값을 입력하세요.</>
            ) : "서버가 발급한 토큰을 입력하세요."} 토큰은 이 브라우저 탭에서만 사용합니다.
          </p>
        </div>
        <div className="connection-address">
          <code>{baseUrl}</code>
          {health && (
            <span>
              {health.implementation || "API"} · 엔진{" "}
              {health.engineReady ? "준비됨" : "확인 필요"}
            </span>
          )}
        </div>
        <div className="settings-actions">
          <span>서버를 바꾸면 새 대화가 시작됩니다</span>
          <button className="secondary-button" type="submit">
            <RotateCw size={14} />
            연결 적용
          </button>
        </div>
      </form>
      {notice && (
        <div
          className={`toast ${notice.type}`}
          role={notice.type === "error" ? "alert" : "status"}
        >
          {notice.type === "error" ? (
            <CircleAlert size={17} />
          ) : (
            <CircleCheck size={17} />
          )}
          {notice.text}
          <button aria-label="알림 닫기" onClick={() => setNotice(null)}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

const SUGGESTIONS = [
  {
    icon: FileCode2,
    title: "프로젝트 살펴보기",
    prompt: "현재 프로젝트의 구조와 주요 기능을 살펴보고 설명해 줘.",
    caption: "코드 구조와 주요 흐름 파악",
  },
  {
    icon: FlaskConical,
    title: "테스트 함께 작성하기",
    prompt:
      "현재 프로젝트의 테스트 구성을 확인하고, 보완하면 좋을 테스트를 제안해 줘.",
    caption: "놓치기 쉬운 시나리오 점검",
  },
  {
    icon: Code2,
    title: "코드 개선하기",
    prompt: "현재 프로젝트의 코드를 검토하고 개선할 수 있는 부분을 제안해 줘.",
    caption: "더 읽기 쉬운 코드로 정리",
  },
];

export default function App() {
  const [backend, setBackendState] = useState(() => {
    return initialBackend(localValue("chatengine.backend", DEFAULT_BACKEND));
  });
  const [customUrl, setCustomUrl] = useState(() =>
    localValue("chatengine.customUrl", BACKENDS[DEFAULT_BACKEND].url),
  );
  const [serverTokens, setServerTokens] = useState({});
  const [view, setView] = useState("chat");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [health, setHealth] = useState(null);
  const [settings, setSettings] = useState(null);
  const [apiKeySet, setApiKeySet] = useState(false);
  const [connectionLoading, setConnectionLoading] = useState(true);
  const [connectionFailure, setConnectionFailure] = useState(null);
  const needsToken = connectionFailure?.status === 401;
  const connectionError = needsToken
    ? "서버 인증이 필요합니다. 서버 액세스 토큰을 입력하고 연결 적용을 누르면 모델 설정을 불러옵니다."
    : connectionFailure instanceof TypeError
      ? "API 서버에 연결할 수 없습니다. 서버 주소와 실행 상태를 확인해 주세요."
      : connectionFailure?.message;
  const [refresh, setRefresh] = useState(0);
  const [messages, setMessages] = useState([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [sessionId, setSessionId] = useState(null);
  const [showScroll, setShowScroll] = useState(false);
  const activeRequest = useRef(null);
  const sidebarRef = useRef(null);
  const scrollArea = useRef(null);
  const endRef = useRef(null);
  const promptRef = useRef(null);
  const nearBottom = useRef(true);
  const composing = useRef(false);
  let baseUrl;
  try {
    baseUrl = normalizeBaseUrl(BACKENDS[backend]?.url || customUrl);
  } catch {
    baseUrl = BACKENDS[DEFAULT_BACKEND].url;
  }
  const backendLabel = labelOf(backend);
  function tokenFor(url) {
    return serverTokens[url] ?? sessionValue(`chatengine.serverToken:${url}`);
  }
  const token = tokenFor(baseUrl);
  useEffect(() => {
    // Older versions did not record which API received this credential.
    try {
      sessionStorage.removeItem("chatengine.serverToken");
    } catch {
      /* Storage is optional. */
    }
  }, []);

  function resetConversation() {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setMessages([]);
    setSessionId(null);
    setPrompt("");
    setBusy(false);
    nearBottom.current = true;
    setShowScroll(false);
  }
  function setBackend(value) {
    if (value !== backend) {
      resetConversation();
      setBackendState(value);
      try {
        writeStorage(localStorage, "chatengine.backend", value);
      } catch {
        /* Optional persistence. */
      }
    }
  }
  function applyCustomUrl(value) {
    const normalized = normalizeBaseUrl(value);
    if (normalized !== customUrl) {
      resetConversation();
      setCustomUrl(normalized);
      try {
        writeStorage(localStorage, "chatengine.customUrl", normalized);
      } catch {
        /* Optional persistence. */
      }
    }
  }
  function setToken(url, value) {
    if (value !== tokenFor(url)) {
      resetConversation();
      setServerTokens((current) => ({ ...current, [url]: value }));
      try {
        writeStorage(sessionStorage, `chatengine.serverToken:${url}`, value);
      } catch {
        /* Optional persistence. */
      }
    }
  }
  function navigate(next) {
    setView(next);
    setSidebarOpen(false);
  }
  function newChat() {
    resetConversation();
    navigate("chat");
    requestAnimationFrame(() => promptRef.current?.focus());
  }
  const reload = () => setRefresh((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    setConnectionLoading(true);
    setConnectionFailure(null);
    setHealth(null);
    setSettings(null);
    setApiKeySet(false);
    Promise.all([
      apiFetch(baseUrl, "/api/health", {
        token,
        signal: controller.signal,
      }).then((response) => response.json()),
      apiFetch(baseUrl, "/api/settings", {
        token,
        signal: controller.signal,
      }).then((response) => response.json()),
    ])
      .then(([nextHealth, nextSettings]) => {
        if (controller.signal.aborted) return;
        setHealth(nextHealth);
        setSettings(nextSettings);
        setApiKeySet(Boolean(nextSettings.apiKeySet));
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setConnectionFailure(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) setConnectionLoading(false);
      });
    return () => controller.abort();
  }, [baseUrl, token, refresh]);
  useEffect(() => () => activeRequest.current?.abort(), []);
  useEffect(() => {
    if (!sidebarOpen) return;
    const previousFocus = document.activeElement;
    const focusable = () => [
      ...sidebarRef.current.querySelectorAll(
        "a[href],button:not([disabled]),select:not([disabled])",
      ),
    ];
    focusable()[0]?.focus();
    function menuKeyboard(event) {
      if (event.key === "Escape") {
        setSidebarOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      const first = items[0];
      const last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
    window.addEventListener("keydown", menuKeyboard);
    return () => {
      window.removeEventListener("keydown", menuKeyboard);
      previousFocus?.focus();
    };
  }, [sidebarOpen]);
  useEffect(() => {
    function shortcut(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        resetConversation();
        setView("chat");
        setSidebarOpen(false);
        requestAnimationFrame(() => promptRef.current?.focus());
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  useEffect(() => {
    if (nearBottom.current && view === "chat")
      endRef.current?.scrollIntoView({
        behavior: busy ? "instant" : "smooth",
        block: "end",
      });
  }, [messages, view, busy]);
  useEffect(() => {
    if (promptRef.current) {
      promptRef.current.style.height = "auto";
      promptRef.current.style.height = `${Math.min(promptRef.current.scrollHeight, 180)}px`;
    }
  }, [prompt, view]);

  async function send(event) {
    event?.preventDefault();
    const text = prompt.trim();
    if (!text || busy) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const id = crypto.randomUUID();
    let assistant = createAssistant(id);
    const oldSession = sessionId;
    setMessages((current) => [
      ...current,
      { id: crypto.randomUUID(), role: "user", text },
      assistant,
    ]);
    setPrompt("");
    setBusy(true);
    nearBottom.current = true;
    let receivedDone = false;
    try {
      const response = await apiFetch(baseUrl, "/api/chat", {
        token,
        method: "POST",
        body: JSON.stringify({
          prompt: text,
          ...(oldSession ? { sessionId: oldSession } : {}),
        }),
        signal: controller.signal,
      });
      await consumeEventStream(response, (envelope) => {
        if (controller.signal.aborted || activeRequest.current !== controller)
          return;
        assistant = applyEnvelope(assistant, envelope);
        if (envelope.type === "done") receivedDone = true;
        if (assistant.sessionId) setSessionId(assistant.sessionId);
        setMessages((current) =>
          current.map((message) => (message.id === id ? assistant : message)),
        );
      });
      if (!receivedDone && !controller.signal.aborted)
        throw new Error(
          "완료 이벤트를 받기 전에 연결이 종료되었습니다. 서버 실행 기록을 확인해 주세요.",
        );
    } catch (error) {
      if (activeRequest.current !== controller) return;
      const cancelled =
        error.name === "AbortError" || controller.signal.aborted;
      assistant = {
        ...assistant,
        status: cancelled ? "cancelled" : "failed",
        error: cancelled
          ? ""
          : error instanceof TypeError
            ? "연결이 끊어졌습니다. API 서버가 실행 중인지 확인해 주세요."
            : error.message,
        endedAt: Date.now(),
        processes: assistant.processes.map((item) =>
          item.status === "running"
            ? { ...item, status: cancelled ? "cancelled" : "failed" }
            : item,
        ),
      };
      setMessages((current) =>
        current.map((message) => (message.id === id ? assistant : message)),
      );
    } finally {
      if (activeRequest.current === controller) {
        setBusy(false);
        activeRequest.current = null;
        promptRef.current?.focus();
      }
    }
  }
  function stop() {
    activeRequest.current?.abort();
  }
  function scrollDown() {
    nearBottom.current = true;
    setShowScroll(false);
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }
  const canSend =
    Boolean(prompt.trim()) &&
    !busy &&
    Boolean(health?.engineReady) &&
    !connectionLoading;

  return (
    <div className="app-shell">
      {sidebarOpen && (
        <button
          className="sidebar-scrim"
          aria-label="메뉴 닫기"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside
        ref={sidebarRef}
        className={`sidebar ${sidebarOpen ? "open" : ""}`}
        aria-label="주 메뉴"
      >
        <a
          className="brand"
          href="#"
          onClick={(event) => {
            event.preventDefault();
            navigate("chat");
          }}
        >
          <Logo />
          <span>
            ChatEngine<span className="brand-caption">DEVELOPER CONSOLE</span>
          </span>
        </a>
        <button className="new-chat-button" onClick={newChat}>
          <Plus size={17} />새 대화<span>⌘ K</span>
        </button>
        <div className="nav-label">WORKSPACE</div>
        <nav>
          <button
            className={`nav-item ${view === "chat" ? "active" : ""}`}
            onClick={() => navigate("chat")}
          >
            <MessageSquare size={17} />
            플레이그라운드{view === "chat" && <span className="active-dot" />}
          </button>
          <button
            className={`nav-item ${view === "settings" ? "active" : ""}`}
            onClick={() => navigate("settings")}
          >
            <Settings2 size={17} />
            엔진 설정
          </button>
        </nav>
        <div className="sidebar-context">
          <div className="nav-label">현재 대화</div>
          <div className="context-row">
            <span className="context-icon">
              <Workflow size={14} />
            </span>
            <div>
              <strong>{sessionId ? "대화 이어가는 중" : "새로운 세션"}</strong>
              <span>
                {sessionId
                  ? `${sessionId.slice(0, 8)}…`
                  : "첫 메시지로 시작하세요"}
              </span>
            </div>
            {sessionId && <span className="session-live" />}
          </div>
          {messages.length > 0 && (
            <div className="session-stats">
              메시지{" "}
              {messages.filter((message) => message.role === "user").length}개
              <span>·</span>이 탭에서만 유지
            </div>
          )}
        </div>
        <div className="sidebar-bottom">
          <div className="engine-card">
            <div className="engine-card-heading">
              <span className="server-icon">
                <Server size={16} />
              </span>
              <strong>실행 엔진</strong>
              <button
                className="icon-button"
                onClick={reload}
                aria-label="서버 연결 다시 확인"
                title="서버 연결 다시 확인"
                disabled={connectionLoading}
              >
                <RotateCw
                  size={13}
                  className={connectionLoading ? "spin" : ""}
                />
              </button>
            </div>
            <div className="backend-selector">
              <select
                aria-label="API 서버 선택"
                value={backend}
                onChange={(event) => setBackend(event.target.value)}
              >
                <option value="qwen">Qwen Code</option>
                <option value="codex">Codex</option>
                <option value="custom">Custom API</option>
              </select>
              <ChevronDown size={13} />
            </div>
            <div className="engine-status" role="status">
              <span
                className={
                  health
                    ? health.engineReady
                      ? "online-dot"
                      : "warning-dot"
                    : connectionLoading
                      ? "pending-dot"
                      : "offline-dot"
                }
              />
              {connectionLoading
                ? "서버 연결 확인 중"
                : health
                  ? health.engineReady
                    ? "연결됨 · 엔진 준비 완료"
                    : "연결됨 · 엔진 확인 필요"
                  : needsToken ? "서버 인증 필요" : "서버 연결 안 됨"}
            </div>
          </div>
          <div className="sidebar-footnote">
            <ShieldCheck size={13} />
            <span>내 환경에서, 내 API로</span>
            <span className="version">v1.0</span>
          </div>
        </div>
      </aside>
      <main className="main-panel">
        <header className="topbar">
          <div className="topbar-left">
            <button
              className="icon-button mobile-menu"
              aria-label="메뉴 열기"
              onClick={() => setSidebarOpen(true)}
            >
              <Menu size={20} />
            </button>
            <span className="breadcrumb">워크스페이스</span>
            <ChevronRight size={13} />
            <strong>{view === "chat" ? "플레이그라운드" : "엔진 설정"}</strong>
          </div>
          <div className="topbar-right">
            <span className="implementation-tag">
              <span />
              {backendLabel}
            </span>
            <span className="topbar-divider" />
            <button
              className={`icon-button ${view === "settings" ? "selected" : ""}`}
              title="엔진 설정"
              aria-label="엔진 설정 열기"
              onClick={() => navigate("settings")}
            >
              <Settings2 size={17} />
            </button>
          </div>
        </header>
        {view === "settings" ? (
          <div className="settings-scroll">
            <SettingsPage
              key={`${baseUrl}-${token}`}
              settings={settings}
              setSettings={setSettings}
              apiKeySet={apiKeySet}
              setApiKeySet={setApiKeySet}
              baseUrl={baseUrl}
              token={token}
              tokenFor={tokenFor}
              setToken={setToken}
              backend={backend}
              setBackend={setBackend}
              customUrl={customUrl}
              applyCustomUrl={applyCustomUrl}
              health={health}
              reload={reload}
              loading={connectionLoading}
              connectionError={connectionError}
              needsToken={needsToken}
              onBack={() => navigate("chat")}
            />
          </div>
        ) : (
          <div className="chat-page">
            {connectionError && (
              <div className="connection-alert" role="alert">
                <CircleAlert size={16} />
                <span>{connectionError}</span>
                <button onClick={reload}>
                  다시 연결
                  <RotateCw size={12} />
                </button>
                <button onClick={() => navigate("settings")}>
                  설정 열기
                  <ArrowRight size={12} />
                </button>
              </div>
            )}
            {health && !health.engineReady && (
              <div className="connection-alert" role="alert">
                <CircleAlert size={16} />
                <span>
                  서버에 연결됐지만 Qwen 엔진이 준비되지 않았습니다. 서버의 Qwen
                  CLI 설치 상태를 확인해 주세요.
                </span>
                <button onClick={reload}>
                  다시 확인
                  <RotateCw size={12} />
                </button>
              </div>
            )}
            <div
              className={`chat-scroll ${messages.length === 0 ? "empty" : ""}`}
              ref={scrollArea}
              onScroll={() => {
                const area = scrollArea.current;
                nearBottom.current =
                  area.scrollHeight - area.scrollTop - area.clientHeight < 120;
                setShowScroll(!nearBottom.current);
              }}
            >
              {messages.length === 0 ? (
                <div className="welcome">
                  <div className="welcome-badge">
                    <Sparkles size={13} />
                    QWEN CODE WORKSPACE
                  </div>
                  <div className="welcome-symbol">
                    <Logo />
                    <span className="orbit-dot" />
                  </div>
                  <h1>
                    아이디어에서 실행까지,
                    <br />
                    <span>함께 만들어 보세요.</span>
                  </h1>
                  <p>
                    질문을 남기면 ChatEngine이 작업을 시작합니다.
                    <br />
                    답변과 도구 실행 과정을 한곳에서 확인하세요.
                  </p>
                  <div className="suggestion-grid">
                    {SUGGESTIONS.map(
                      ({ icon: Icon, title, prompt: suggestion, caption }) => (
                        <button
                          className="suggestion-card"
                          key={title}
                          onClick={() => {
                            setPrompt(suggestion);
                            promptRef.current?.focus();
                          }}
                        >
                          <span className="suggestion-icon">
                            <Icon size={19} />
                          </span>
                          <strong>{title}</strong>
                          <span>{caption}</span>
                          <ArrowUp size={15} className="suggestion-arrow" />
                        </button>
                      ),
                    )}
                  </div>
                  <div className="welcome-note">
                    <Workflow size={13} />
                    <span>생각 과정부터 실행 결과까지 투명하게</span>
                  </div>
                </div>
              ) : (
                <div
                  className="conversation"
                  aria-label="대화 내용"
                  role="log"
                  aria-live="polite"
                  aria-busy={busy}
                >
                  {messages.map((message) =>
                    message.role === "user" ? (
                      <article className="user-message" key={message.id}>
                        <div className="user-bubble">{message.text}</div>
                      </article>
                    ) : (
                      <AssistantMessage key={message.id} message={message} onAnswer={async (id, answer) => { await apiFetch(baseUrl, '/api/interactions/' + id, { method: 'POST', token, body: JSON.stringify({answer}) }); }} />
                    ),
                  )}
                  <div ref={endRef} className="end-anchor" />
                </div>
              )}
            </div>
            <div className="composer-area">
              {showScroll && (
                <button
                  className="scroll-bottom"
                  aria-label="최신 메시지로 이동"
                  onClick={scrollDown}
                >
                  <ArrowDown size={16} />
                </button>
              )}
              <div className="composer-container">
                <form
                  className={`composer ${busy ? "is-busy" : ""}`}
                  onSubmit={send}
                >
                  <textarea
                    ref={promptRef}
                    aria-label="메시지"
                    placeholder={
                      busy
                        ? "실행 중입니다. 다음 질문을 준비해 보세요…"
                        : "무엇을 함께 만들어 볼까요?"
                    }
                    rows="1"
                    maxLength={100000}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    onCompositionStart={() => {
                      composing.current = true;
                    }}
                    onCompositionEnd={() => {
                      composing.current = false;
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing &&
                        !composing.current &&
                        event.keyCode !== 229
                      ) {
                        event.preventDefault();
                        if (canSend) send();
                      }
                    }}
                  />
                  <div className="composer-bottom">
                    <button
                      className="model-chip"
                      type="button"
                      onClick={() => navigate("settings")}
                      title="모델 설정 열기"
                    >
                      <span className="model-icon">
                        <Sparkles size={13} />
                      </span>
                      {settings?.model || "qwen3-coder-plus"}
                      <ChevronDown size={12} />
                    </button>
                    <div className="composer-controls">
                      <span>
                        {busy ? (
                          <>
                            <LoaderCircle size={12} className="spin" />
                            실행 중
                          </>
                        ) : (
                          <>
                            <span className="keyboard-hint">↵</span> 전송
                          </>
                        )}
                      </span>
                      {busy ? (
                        <button
                          className="send-button stop"
                          type="button"
                          aria-label="생성 중지"
                          title="생성 중지"
                          onClick={stop}
                        >
                          <Square size={14} fill="currentColor" />
                        </button>
                      ) : (
                        <button
                          className="send-button"
                          type="submit"
                          disabled={!canSend}
                          aria-label="메시지 전송"
                          title={
                            !health?.engineReady
                              ? "API 서버와 엔진을 먼저 연결해 주세요"
                              : "메시지 전송"
                          }
                        >
                          <ArrowUp size={20} />
                        </button>
                      )}
                    </div>
                  </div>
                </form>
                <div className="composer-footnote">
                  <span>
                    ChatEngine은 실수를 할 수 있습니다. 중요한 결과는 확인해
                    주세요.
                  </span>
                  <span>
                    <Circle size={5} fill="currentColor" />
                    {connectionLoading
                      ? "연결 확인 중"
                      : health?.engineReady
                        ? `${backendLabel} 연결됨`
                        : "연결 필요"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
