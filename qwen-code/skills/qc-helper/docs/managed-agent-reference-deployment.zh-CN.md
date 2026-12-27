# Managed Agent 참조 배포

[English](managed-agent-reference-deployment.md) | [한국어](managed-agent-reference-deployment.zh-CN.md)

Managed Agent 참조 배포물은 아직 실험 단계에 있습니다. 최초로 허용된 토폴로지는: 신뢰할 수 있는 Linux 호스트 한 대에 단일 Java 제어면과 그에 포함된 Runtime Broker, MySQL 데이터베이스 하나, 그리고 호환 가능한 Qwen Hosted Harness. 각 릴리스 버전의 호환성 매니페스트가 해당 버전의 권위 있는 근거입니다.

## 배포 단계 선택

각 단계는 이전 단계 위에 구축됩니다:

| 단계                     | 실행 내용                                                            | 추가 내용                                                                                                       |
| ------------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1. 순수 텍스트 Hosted Session | 신뢰할 수 있는 Linux 호스트 한 대에 있는 Java 제어면, Hosted Harness 하나, MySQL     | —                                                                                                                |
| 2. local-process 도구    | Workspace에 적용되는 Hosted 도구, 예를 들어 파일 접근 및 시작된 전면 Shell | 내장 Runtime Broker, 동일 호스트의 Runtime worker, Runtime 자격증명 키, Runtime state 디렉터리 및 등록된 Workspace |
| 3. Kubernetes            | 클러스터 내 API, Harness, MySQL                                        | 소스코드에서 빌드된 컨테이너 이미지, Helm chart로 설치, 본 배포물의 검수 범위에 포함되지 않음                                             |

목표가 도구 사용이라 하더라도, 먼저 1단계부터 시작하십시오. 도구를 호출하지 않는 Turn을 완료하면 제어면, Harness, 모델, 데이터베이스가 모두 준비되었음을 동시에 입증할 수 있습니다; 이후 2단계에서 동일 배포에 도구를 활성화합니다.

## 1단계: 순수 텍스트 Hosted Session

한 대의 호스트에 제어면 하나, Harness 하나, MySQL 하나가 있습니다. 순서대로 실행: 압축 파일 검증, 자격증명 생성, Harness 시작, 구성 확인, 제어면 시작, 마지막으로 첫 번째 Session 완료.

### 검증 및 압축 해제

동일한 GitHub prerelease에서 압축 파일, 독립 매니페스트 및 `SHA256SUMS.txt`를 다운로드하고, 압축 해제 전 검증을 완료합니다:

```bash
sha256sum --check SHA256SUMS.txt
tar -xzf qwen-managed-agent-reference-<version>.tar.gz
cd qwen-managed-agent-reference-<version>
sha256sum --check SHA256SUMS
```

`manifest.json`를 확인합니다. `source.revision`이 검토된 revision인지 확인하고, `compatibility.qwenCodeVersion`가 CLI/Harness 설치와 일치하는지, 목표 데이터베이스가 `compatibility.databaseSchema.latestMigrationVersion`를 수용할 수 있는지 확인합니다. 어느 하나라도 검증 합계 또는 호환성 검사가 실패하면 배포물은 무효로 간주됩니다.

### 전제 조건

- 신뢰할 수 있는 애플리케이션 호스트는 Linux를 사용합니다.
- JDK 21 또는 그 이상의 버전。
- Node.js는 `compatibility.node`을 만족하고，Qwen Code는 `compatibility.qwenCodeVersion`와 일치합니다。
- MySQL 8，빈 데이터베이스를 사용하거나 이전 버전 호환 참고 배포물 관리 데이터베이스를 사용합니다。
- Harness가 사용하는 모델 서비스, 예를 들어 OpenAI와 호환되는 서비스 엔드포인트 및 해당 모델 ID와 API 키。
- 개인적이며 영구적인 Workspace 디렉터리；2단계은 Runtime state 디렉터리도 필요합니다。
- 압축 파일 외부에 안정적으로 저장된 데이터베이스 자격 증명 및 Harness 토큰；2단계은 Runtime credential key ring도 필요합니다。

Java 압축 패키지에 npm CLI가 포함되지 않습니다. 정확히 호환되는 Qwen Code revision을 별도로 설치하거나 빌드하세요：Harness가 `qwen serve`으로 실행하고, 2단계의 Runtime worker가 그 `dist/cli.js`을 실행합니다。

### 생성 자격 증명

`bin/qwen-managed-agent-bootstrap` 은 공유 Harness token과 capability digest, broker token, Runtime 자격 증명 키 및 데이터베이스 비밀번호를 생성합니다. 그것은 `config/harness.env`, `config/server.env`, `config/application.yml` 및 `config/mysql-setup.sql`를 기록하며, 권한은 0600입니다; 대상 파일이 이미 존재하면 `--force`가 전달되지 않는 한 덮어쓰기를 거부합니다; 경로만 출력하고 secret은 출력하지 않습니다：

```bash
bin/qwen-managed-agent-bootstrap
```

token 및 digest, 그리고 도구 경로에 필요한 Broker URL과 token은 `harness.env`에만 기록됩니다：`server.env`은 `QWEN_MANAGED_AGENT_HARNESS_CREDENTIALS_FILE`을 통해 해당 파일을 가리키며, 제어면에서 이 값들을 읽습니다. 만약 해당 파일이 `QWEN_MANAGED_AGENT_HARNESS_TOKEN` 또는 `QWEN_MANAGED_AGENT_CAPABILITY_DIGEST`와 동시에 설정되거나, 파일 내 Broker token이 `QWEN_MANAGED_AGENT_RUNTIME_BROKER_TOKEN`와 동시에 설정되면, 제어면은 시작을 거부합니다. 따라서 교체 시 하나의 파일만 수정하면 됩니다. 생성된 `harness.env`와 `server.env`는 직접 shell source에 사용하거나 systemd의 `EnvironmentFile`로도 사용할 수 있습니다。

`server.env` 은 `QWEN_MANAGED_AGENT_WORKSPACE_CWD` 에서 `/srv/qwen-workspace`를 Workspace 디렉터리로 기록합니다；해당 디렉터리를 생성하거나, 변수를 이미 존재하는 디렉터리로 변경하세요. Session Store는 이 디렉터리에서 workspace ID를 유도하므로, 이미 Session이 있으면 다시 변경하지 마세요。

`mysql-setup.sql` 은 `qwen_managed_agent` 데이터베이스와 `server.env`에 명시된 `qwen` 계정(`localhost` 및 `127.0.0.1` 각각 하나)를 생성하고, Flyway에 필요한 `performance_schema` 권한을 부여합니다. MySQL 관리자 권한으로 한 번 실행하세요, 예: `mysql -u root < config/mysql-setup.sql`, 그 후 삭제합니다; 비밀번호는 `server.env`에 저장됩니다. 첫 번째 실패 구문에서 중단하므로 기존 데이터베이스나 계정을 변경하지 않습니다. 컨테이너 내 MySQL은 게이트웨이 주소를 보며 `127.0.0.1`가 아니라 그 주소를 사용합니다; 그 호스트에 계정을 생성하세요。

systemd 레이아웃에서는 root 권한으로 실행하고 `--directory /etc/qwen-managed-agent --service-user qwen-managed-agent`을 전달합니다. 이때 `harness.env`와 `application.yml`는 서비스 계정 소유이며, `server.env`는 `0640 root:qwen-managed-agent`이며, 새 디렉터리는 `0750 root:qwen-managed-agent`, `mysql-setup.sql`는 여전히 root 소유입니다. 계정이 없거나 디렉터리에 접근할 수 없으면 bootstrap은 실행을 거부합니다. `server.env` 은 또한 `QWEN_MANAGED_AGENT_SERVICE_USER`을 기록하므로, root 권한으로 사전 검사를 수행하더라도 해당 계정의 파일 접근 권한을 확인합니다。

### Hosted Harness 시작

`config/harness.env` 로 Harness를 시작하고 모델 호출을 구성하세요. 이 파일에는 Harness 토큰, capability digest 및 Broker 설정이 포함됩니다. Qwen Code는 `OPENAI_API_KEY`, `OPENAI_BASE_URL` 및 `OPENAI_MODEL`에서 OpenAI와 호환되는 모델 서비스를 읽어들입니다; 다른 서비스는 [인증 설명](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md)을 참고하세요。

```bash
set -a; . config/harness.env; set +a
export OPENAI_API_KEY='<model-api-key>'
export OPENAI_BASE_URL='https://<openai-compatible-endpoint>/v1'
export OPENAI_MODEL='<model-id>'
qwen serve --profile hosted-harness --port 4170 --hostname 127.0.0.1 --no-web
```

systemd 레이아웃에서는 이 세 모델 변수를 순수 `KEY=value` 라인으로 `harness.env`에 기록하세요。

Harness는 loopback을 지속적으로 수신합니다. Hosted Harness 프로파일은 다른 포트로 전환되지 않습니다：`--port`가 사용 중이면 Harness가 시작에 실패하고 포트 번호를 표시합니다。

bootstrap이 생성한 파일을 사용하지 않을 경우, token과 capability digest를 선택하고 Harness와 Java 제어면이 동일한 값을 사용하도록 설정하세요：

```bash
export QWEN_MANAGED_AGENT_HARNESS_TOKEN='<private-random-token>'
export QWEN_MANAGED_AGENT_CAPABILITY_DIGEST='sha256:<64-hex-digest>'

QWEN_SERVER_TOKEN="$QWEN_MANAGED_AGENT_HARNESS_TOKEN" \
QWEN_HOSTED_HARNESS_CAPABILITY_DIGEST="$QWEN_MANAGED_AGENT_CAPABILITY_DIGEST" \
qwen serve --profile hosted-harness --port 4170 --hostname 127.0.0.1 --no-web
```

### 사전 검사

두 번째 터미널에서 `config/server.env`을 로드합니다; bootstrap으로 생성된 파일을 사용하지 않을 경우, 아래 제어면 섹션에 나열된 변수를 내보냅니다. Harness가 실행 중일 때, 최초 시작 전 및 매번 새 제품을 설치한 후, 시작 스크립트로 `--check`을 실행합니다. 서버 방식으로 설정을 읽으므로 배포 패키지의 루트 디렉터리(즉, 서버 작업 디렉터리)에서 실행하십시오: `SPRING_CONFIG_ADDITIONAL_LOCATION`이 지정한 파일, 작업 디렉터리의 `application.yml` 및 `config/application.yml`, 이들 파일이 가져오는 파일 및 해당 프로파일 변형, 그리고 환경 변수를 읽습니다. systemd로 서버를 실행할 경우, `systemd/README.zh-CN.md`에 명시된 방법대로 유닛 샌드박스 내에서 실행하십시오. 이 샌드박스는 서버에게 `/home`, `/root`, `/run/user`를 숨기고, 호스트의 `/tmp`와 `/var/tmp`도 숨깁니다. 예비 검사는 리스닝을 시작하지 않으며, 입력 항목마다 한 줄씩 결과를 출력합니다. 읽은 각 파일은 `config` 한 줄에 하나씩 차지합니다; 서버가 설정 때문에 시작할 수 없을 경우, 원인을 설명하는 한 줄 `config`만 출력합니다:

```bash
set -a; . config/server.env; set +a
bin/qwen-managed-agent-server --check
```

검사 범위에는 JDK, 서비스 계정, 각 설정 파일 및 해당 권한(또는 서버가 시작할 수 없는 이유: 지정된 파일이 존재하지 않음, 서비스 계정이 읽을 수 없는 파일, YAML 오류와 그 행 번호(다른 파일 내부에서 import된 파일이 아닌 경우 해당 파일도 표시))이 포함됩니다. 서비스 계정이 읽고, 접근하거나 열거할 수 있지만, 검사를 실행하는 계정이 읽을 수 없거나 접근하거나 열거할 수 없는 파일이나 디렉터리(이 경우 해당 계정 또는 root로 검사를 실행하라는 메시지를 표시), 자격 증명 키링, 시작 시 속성 검증, auth와 바인딩 조합, Harness, Workspace 파일과 Shell의 교차 설정(마운트, 생성 루트 또는 SSH 노드 요구사항 포함), Broker 자격 증명과 디렉터리, Workspace `cwd`, 포트 사용 여부, 이전 실행에 남은 Runtime worker, MySQL 연결성, `performance_schema` 권한 및 Flyway 버전과 `manifest.json`의 일치성. secret이 포함된 설정 파일이 group 또는 others에 대해 읽기 가능할 경우 `WARN`입니다. `WARN`와 `SKIP`는 실패를 일으키지 않습니다; 어떤 `FAIL`도 종료 코드가 1입니다.

`harness` 행은 첫 번째 Session처럼 단일 설정 Harness와 협상합니다; Harness pool을 사용할 때는 Session Store가 활성화되고 binding key가 설정된 경우에만 pool 엔드포인트를 건너뛰며, 그렇지 않으면 FAIL을 반환합니다. capability digest가 일치하지 않거나, 프로토콜이 없거나 필수 feature가 없거나, Harness가 설정된 Workspace 프로파일에 필요한 lifecycle을 누락한 경우 FAIL을 반환합니다; Harness가 실행 중인 Qwen Code 버전이 `manifest.json`에 명시된 것과 다르거나, Harness가 버전을 명시하지 않은 경우 WARN을 출력합니다. 포트 검사는 서버와 마찬가지로 실제로 설정 주소에 바인드하므로, 방금 중지된 서버가 `TIME_WAIT` 포트에 남아 있어도 빈 포트로 간주됩니다; `workers` 행은 Runtime 상태 디렉터리에서 여전히 실행 중인 worker에 대해 경고를 표시하므로, 먼저 서비스를 중지해야 합니다. 서비스 실행 중에는 `--online`를 추가하세요: 포트 관련 행은 프로세스가 리스닝 중인지 확인하도록 변경합니다; `workers` 행은 중지된 서버에 남아 있는 worker만 보고하며, 지속 모드 Broker는 이를 건너뛰는데, 이는 해당 worker를 인수하기 때문입니다. 이 명령은 기본 Workspace storage 등록을 검증하지 않습니다.

첫 번째 시작 전 데이터베이스는 비어 있습니다: `database` 행은 스키마가 아직 마이그레이션되지 않았다고 보고하고, `capacity` 행은 WARN을 표시하여 읽어야 할 테이블이 존재하지 않음을 알립니다. 첫 시작 시 해당 테이블들이 생성되며, 이후 두 행 모두 통과합니다.

데이터베이스의 Flyway 버전이 `manifest.json`에 명시된 버전보다 낮을 때, `database` 행은 WARN을 출력합니다: 이는 업그레이드 후 새 버전 최초 시작 마이그레이션 이전의 데이터베이스 상태이며, 첫 시작 시 마이그레이션이 완료됩니다. 데이터베이스 버전이 더 높을 경우 FAIL을 반환합니다. 버전이 정확히 `manifest.json`에 명시된 버전과 일치하면, 해당 행은 서버 시작 시와 같이 스키마를 검증하며, 일치하지 않으면 FAIL을 반환합니다. 예를 들어 실험 버전이 현장에서 스키마 베이스라인을 변경한 경우가 이에 해당합니다.

### Java 제어면 시작

같은 터미널에서 제어면을 시작합니다:

```bash
bin/qwen-managed-agent-server
```

bootstrap으로 생성된 파일을 사용하지 않을 경우, 동일한 Harness와 데이터베이스, 그리고 이미 존재하는 Workspace 디렉터리를 설정합니다:

```bash
export SPRING_DATASOURCE_URL='jdbc:mysql://127.0.0.1:3306/qwen_managed_agent'
export SPRING_DATASOURCE_USERNAME='qwen'
export SPRING_DATASOURCE_PASSWORD='<private-password>'
export QWEN_MANAGED_AGENT_HARNESS_ENABLED='true'
export QWEN_MANAGED_AGENT_HARNESS_BASE_URL='http://127.0.0.1:4170'
export QWEN_MANAGED_AGENT_HARNESS_TOKEN='<private-random-token>'
export QWEN_MANAGED_AGENT_CAPABILITY_DIGEST='sha256:<64-hex-digest>'
export QWEN_MANAGED_AGENT_WORKSPACE_CWD='/srv/qwen-workspace'

bin/qwen-managed-agent-server
```

환경 변수로 표현할 수 없는 설정(예: Runtime 자격 증명 키링)은 `config/application.yml`에 기록됩니다. bootstrap은 해당 파일을 생성하며, 그렇지 않다면 패키지 템플릿에서 복사하고 권한을 제한합니다:

```bash
cp config/application.example.yml config/application.yml
chmod 600 config/application.yml
```

두 개의 시작 스크립트는 해당 파일이 존재할 경우 자동으로 로드됩니다. 이 시작 스크립트는 압축 파일 내의 server JAR을 사용합니다. Spring Flyway는 서비스가 ready 상태가 되기 전에 전방 데이터베이스 마이그레이션을 실행합니다. 대기：

```bash
curl --fail http://127.0.0.1:8080/actuator/health
```

Harness를 켜면 Managed Session Store가 활성화됩니다. Store의 base URL은 기본적으로 이 서비스의 평문 loopback 리스닝을 가리키며; workspace ID는 기본적으로 Runtime Broker가 `QWEN_MANAGED_AGENT_WORKSPACE_CWD`에서 도출한 값을 사용합니다. 따라서 2단계에서 도구 경로를 열어도 신원은 변하지 않습니다. 이미 `QWEN_MANAGED_AGENT_WORKSPACE_ID`을 설정한 배포는 이를 유지해야 합니다：바인딩되지 않은 Session은 해당 ID에서 Store 범위를 해석합니다. Harness가 다른 주소를 통해 이 서비스를 접근해야 하거나, 해당 리스닝이 TLS를 제공할 때만 `QWEN_MANAGED_AGENT_SESSION_STORE_BASE_URL`를 설정합니다.

기본 구성은 순수 텍스트 Hosted Session을 지원합니다. 서명이나 인증 엔드포인트를 설정하지 않는 한, 서비스는 loopback만 청취할 수 있습니다. 모든 설정 및 해당 환경 변수와 기본값은 [구성 참고](managed-agent-configuration-reference.zh-CN.md)에서 확인할 수 있으며, 패키지와 함께 `docs/configuration.zh-CN.md`에 제공됩니다. 전체 인증, API 및 capability 구성은 패키지와 함께 `docs/server-reference.md`에 제공됩니다。

### 첫 번째 Session 실행

기본 loopback 리스닝을 사용할 경우, API는 `X-Qwen-Tenant-Id` 요청 헤더에서 테넌트를 읽어옵니다. Session을 생성하고, 그 첫 번째 Turn에서 모델에게 질문합니다：

```bash
key="first-session-$(date +%s)"
curl --fail -X POST http://127.0.0.1:8080/v1/agents/sessions \
  -H 'X-Qwen-Tenant-Id: default' -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $key" \
  -d '{"agent_id":"qwen-code","input":[{"type":"input_text","text":"Say hello."}]}'
```

`Idempotency-Key` 요청 헤더는 필수입니다. 매 검사마다 새로운 key를 사용하고, 동일한 요청을 재시도할 때만 해당 key를 재사용합니다：동일한 key는 동일한 Session을 반환하며 새로 만들지 않으므로, 이후 검사에서 이전 key를 계속 사용하면 이전 Session과 그 결과만 재생됩니다. 응답에는 Session의 `id`가 포함됩니다. `after=0`부터 그 이벤트를 읽어옵니다：

```bash
curl --fail -H 'X-Qwen-Tenant-Id: default' \
  'http://127.0.0.1:8080/v1/agents/sessions/<id>/events?after=<after>&limit=100'
```

각 페이지는 최대 `limit`개의 이벤트를 반환하며, `sequence` 기준으로 정렬됩니다. `after`를 마지막으로 수신한 이벤트의 `sequence`로 설정하고, 페이지가 비어 있을 때는 그대로 유지한 뒤 계속 폴링하여 `"terminal": true` 이벤트가 나타날 때까지 진행합니다。

성공적인 Turn은 `turn.completed`으로 종료되며, 모델의 응답은 그 이전 `item.output_text.delta` 이벤트의 `text`에 있습니다. 종료 이벤트가 `turn.failed`이거나 Turn 시간 내에 종료 이벤트가 없으면 문제는 Harness 또는 모델에 있으며, Harness 로그가 원인을 제공합니다. 이 Session은 배포 성공을 증명하는 첫 번째 사례이며; 매번 업그레이드 후 다시 수행하고, systemd 레이아웃에서는 `verify --turn`가 바로 그 작업을 수행합니다。

### systemd

배포물에는 정해진 단일 머신 토폴로지를 위한 `systemd/` 유닛과 환경 템플릿이 포함됩니다. 제어면 유닛은 `KillMode=process`를 사용하여 Runtime worker가 Broker 재시작 후에도 계속 살아있도록 하고, Harness 유닛은 `KillMode=mixed`를 사용하여 해당 도구 프로세스가 Harness와 함께 종료되도록 합니다. 설치 단계는 `systemd/README.zh-CN.md`를 참조하십시오。

## 2단계: local-process 도구

2단계는 사용 가능한 1단계 배포 위에 Hosted 도구를 활성화합니다. 임베디드 Runtime Broker는 Runtime worker를 스케줄링하며, 이는 동일 호스트에서 Workspace 도구를 실행하는 Node.js 프로세스입니다. 도구 실행에는 기존의 fail-closed Runtime 및 Workspace 구성이 필요합니다. 1단계 설정 위에 최소한 다음을 구성합니다：

```bash
export QWEN_MANAGED_AGENT_RUNTIME_BROKER_ENABLED='true'
# harness.env에 QWEN_MANAGED_RUNTIME_BROKER_TOKEN이 이미 포함된 경우(bootstrap이 생성한 그대로) 이 행을 생략합니다。
export QWEN_MANAGED_AGENT_RUNTIME_BROKER_TOKEN='<private-random-token>'
export QWEN_MANAGED_AGENT_RUNTIME_CREDENTIAL_KEY_ID='reference-v1'
export QWEN_MANAGED_AGENT_RUNTIME_CREDENTIAL_KEY='<base64-encoded-32-byte-key>'
export QWEN_MANAGED_AGENT_RUNTIME_STATE_DIRECTORY='/var/lib/qwen-managed-agent/runtime'
export QWEN_MANAGED_AGENT_NODE_EXECUTABLE='/usr/bin/node'
export QWEN_MANAGED_AGENT_RUNTIME_WORKER_ENTRY='/opt/qwen-code/dist/cli.js'
export QWEN_MANAGED_AGENT_RUNTIME_VERIFIED_WORKSPACE_RECOVERY_ENABLED='true'
```

Hosted Harness는 자체 환경을 통해 동일한 Broker에 접근하며, 명령행이나 위의 제어면 변수들을 거치지 않습니다：`harness.env`(또는 Harness를 시작하는 환경)에서 `QWEN_MANAGED_RUNTIME_BROKER_URL='http://127.0.0.1:4182'`를 설정하고, `QWEN_MANAGED_RUNTIME_BROKER_TOKEN`를 Broker 토큰으로 지정합니다。`qwen serve`가 이를 읽은 후 두 변수를 자신의 환경에서 삭제하므로, Harness가 시작된 프로세스는 토큰을 상속받지 않습니다；제어면은 또한 `QWEN_MANAGED_RUNTIME_BROKER_`로 시작하는 변수를 Runtime worker 밖으로 차단합니다。bootstrap으로 생성된 파일을 사용할 경우, `harness.env`가 이미 이 두 항목을 포함하고 있으며, 제어면도 해당 파일에서 Broker 토큰을 읽으므로 `QWEN_MANAGED_AGENT_RUNTIME_BROKER_TOKEN`를 설정하지 않아야 합니다；두 파일 모두 설정하면 시작이 거부됩니다。Harness의 이 두 줄은 동시에 설정하거나 전혀 설정하지 않아야 하며, 각 줄은 일반적인 `KEY=value` 형태로 작성해야 합니다：하나만 설정되었거나 비어있는 파일(Harness도 거부함)，그리고 systemd가 무시하는 `export KEY=value`와 같은 형식은 모두 시작이 거부됩니다。사전 검증의 `broker-url` 행은 Harness의 URL 파서 방식을 따라 파일 내 URL을 읽으며, 따라서 `http://127.1:4182`은 `http://127.0.0.1:4182`와 동등합니다。해당 URL이 `http`를 사용해 직접 Broker 자체의 리스닝을 가리킬 때는 해당 행이 통과합니다。다음 두 경우는 FAIL을 반환합니다：Harness는 이 URL을 거부합니다(URL은 `http` 혹은 `https`의 origin이어야 하며, loopback 인터페이스에서만 평문 `http` 사용 가능)；혹은 `https`로 해당 리스닝을 가리키는데, 평문 HTTP Broker는 이를 수용하지 못합니다。URL이 다른 주소나 포트로 향하면 WARN을 발생시키는데，이는 프록시가 전달할 수 있는 경우에만 해당됩니다；Broker가 loopback 외의 구체적인 주소에 바인딩될 경우(`QWEN_MANAGED_AGENT_RUNTIME_BROKER_ALLOW_NON_LOOPBACK=true` 필요)，항상 이런 방식으로 접근합니다。`0.0.0.0`에 바인딩하는 것도 이 설정이 필요하지만，여전히 loopback에서 서비스를 제공하며 Harness는 직접 `http://127.0.0.1:4182`를 통해 접근하므로 해당 행이 통과합니다。이때 `http://[::1]:4182`와 같은 IPv6 URL은 WARN을 발생시킵니다；제어면 JVM이 두 주소 패밀리를 동시에 리스닝할 때만 해당 바인딩이 IPv6를 허용하고，`-Djava.net.preferIPv4Stack=true`에서는 그렇지 않기 때문입니다。파일에 Broker URL이 없을 경우에도 WARN이 발생합니다：자체 환경이나 명령행으로 이 두 변수를 확보한 Harness는 사전 검증 시 이렇게 판단하며，이는 예상된 경고입니다；이 두 변수를 파일로 옮기려면 `server.env`에서 `QWEN_MANAGED_AGENT_RUNTIME_BROKER_TOKEN`를 제거해야 합니다。

접근 파일, Shell 혹은 child Git 작업 전에, `docs/server-reference.md`에 명시된 “Verified physical Workspace recovery” 절차에 따라 원시 스토리지 등록 및 mount identity 검증을 완료해야 합니다. 등록되지 않았거나 모호한 mount는 사용 불가능하게 유지해야 합니다. Public Shell 실행은 여전히 기본적으로 비활성화됩니다. Shell lifecycle v2는 기본적으로 선언됩니다; 명시적인 lifecycle 목록이 기본값을 대체하며, 빈 목록은 이를 비활성화합니다. MCP lifecycle도 명시적으로 추가해야 합니다. capability 선언은 배포 자격 승인을 의미하지 않습니다。

## 3단계: Kubernetes

[Helm chart](https://github.com/QwenLM/qwen-code/tree/main/deploy/kubernetes)은 검토된 소스 코드 리비전에 대해 빌드한 이미지를 사용하여 하나의 Pod 안에 서명 인증된 Managed Agent API와 사설 Hosted Harness를 설치하고, 영구 볼륨에 MySQL 8.4를 실행합니다. 기본적으로 텍스트 Session을 지원하며, 선택 설정을 통해 신뢰할 수 있는 단일 노드의 Workspace 파일 및 프론트엔드 Shell, 그리고 Managed WebShell 게이트웨이를 활성화할 수 있습니다. 이는 압축 파일에서 설치하는 것이 아니라 소스에서 설치하며, 자체 문서를 따르고 본 배포물의 검증 범위를 확대하지 않습니다. K2 CSI 상주 Workspace는 별도의 독립 배포이며, [`deploy/k2-resident`](https://github.com/QwenLM/qwen-code/tree/main/deploy/k2-resident)를 참고하십시오。

## 운영 배포

### 유지 관리 명령

`bin/qwen-managed-agent-admin <command> [arguments]`은 Spring Boot의 `PropertiesLauncher`를 통해 server jar에서 각종 오프라인 유지 관리 엔트리를 실행합니다, 예를 들어 `storage-registration`, `workspace-migration` 및 모든 CSI 명령 등입니다. 인자를 주지 않고 실행하면 모든 명령이 목록으로 표시됩니다; 특정 명령을 인자 없이 실행하면 해당 사용법이 출력됩니다. server 시작 스크립트와 마찬가지로 `config/application.yml`가 존재하고 `SPRING_CONFIG_ADDITIONAL_LOCATION`가 설정되지 않은 경우 해당 파일을 사용합니다. 대부분 데이터베이스 연결이 필요한 명령은 자체 자격 증명을 사용하며, `server.env` 내의 `SPRING_DATASOURCE_*`를 사용하지 않습니다: Workspace 관련 명령은 `W1_JDBC_URL`, `W1_JDBC_USER` 및 `W1_JDBC_PASSWORD`을 읽고, CSI 관련 명령은 `K2_JDBC_URL`, `K2_JDBC_USER` 및 `K2_JDBC_PASSWORD`을 읽습니다. 두 가지 예외가 있습니다: `operator-recovery`와 `resident-retirement`는 서버의 Spring 설정을 시작하고 해당 데이터소스를 사용하므로, 환경 변수와 `config/application.yml`에서 `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME`, `SPRING_DATASOURCE_PASSWORD` 및 제어면의 다른 설정을 읽습니다; 실행하기 전에 `server.env`를 먼저 로드해야 합니다. `csi-protection`은 데이터베이스에 연결하지 않으며, `resolved-configuration`도 연결하지 않습니다: 이는 실행 환경에서 파싱된 Runtime 상태 디렉터리, 인증 모드 및 신뢰할 수 있는 actor 요청 헤더, 제어면, 그 건강 엔드포인트 및 Hosted Harness의 URL을 출력합니다; 업그레이드 명령은 동일한 방식으로 이를 실행하여 Runtime 상태와 해당 URL을 확인합니다. 각 명령은 오프라인 절차이며 각각 전제 조건이 문서에 기록되어 있으니 실행 전 해당 조건을 충족하십시오. Hosted Shell 복구 절차는 여전히 `bin/qwen-managed-agent-operator-recovery`를 엔트리로 사용하며, `bin/qwen-managed-agent-admin operator-recovery`는 동일한 명령을 실행합니다。

### 업그레이드

systemd 레이아웃에서, 신규 배포물에 포함된 `bin/qwen-managed-agent-upgrade`를 단계별로 실행하여 업그레이드를 수행합니다. 각 단계는 root 권한으로, 이미 해제 및 검증된 새로운 압축 파일 디렉터리에서 실행됩니다：

```bash
cd qwen-managed-agent-reference-<new-version>
# backup에 사용할 옵션(예: --skip-database)도 check에 전달합니다。
bin/qwen-managed-agent-upgrade check
# 새로운 엔트리 접근을 중단하고, 이미 허용된 작업이 완료될 때까지 대기합니다。
bin/qwen-managed-agent-upgrade stop
bin/qwen-managed-agent-upgrade backup --to /var/backups/qwen-managed-agent/<date>
bin/qwen-managed-agent-upgrade install --backup /var/backups/qwen-managed-agent/<date>
# check가 출력한 수동 작업을 수행합니다, 예를 들어 Harness에 Qwen Code를 설치합니다。
bin/qwen-managed-agent-upgrade start
bin/qwen-managed-agent-upgrade verify --tenant <tenant> --turn
# 엔트리 트래픽을 복구합니다。
```

각 단계는 unit, 해당 환경 파일 및 설치된 버전을 다시 읽습니다; 이전 단계에서 남은 상태가 예상과 다르면 실행이 거부되며, 중단된 업그레이드는 실패한 단계부터 이어서 진행할 수 있습니다. unit 이름이 `qwen-managed-agent-server`와 `qwen-hosted-harness`가 아닌 경우, `--server-unit`와 `--harness-unit`를 사용하여 지정합니다; 명령은 이 두 unit을 통해 설치된 버전, 환경 파일 및 서비스 계정을 찾습니다。

- `check`는 아무 변경도 하지 않습니다. 이는 `SHA256SUMS`에 따라 새 배포물을 검증하고, 새·구 버전(버전 번호, 서버 jar 내 Flyway 스크립트, Java, Node.js 및 Qwen Code)을 비교하며, Harness의 Broker 설정, unit 템플릿, 설치된 버전 `config/`의 운영 파일 및 버전 디렉터리 레이아웃을 읽습니다. `backup-tools`와 `runtime-state` 두 행은 주어진 옵션에서 `backup`가 실행 가능한지를 설명하므로, 백업 옵션도 `check`에 전달해야 합니다; 출력되는 계획에는 이러한 옵션이 포함됩니다. 반복 옵션 값에 제어 문자가 포함될 경우, 계획은 `$'...'`로 표기됩니다; bash, ksh, zsh는 이 표기를 복원할 수 있지만 POSIX `/bin/sh`는 불가능하므로, 이러한 표기가 포함된 계획은 위의 셸에서 실행해야 합니다. 각 입력에 대해 한 줄을 출력하고, 이후 전체 계획을 출력하여 수동 작업을 해당 위치에 배치합니다; 어느 하나라도 FAIL이면 종료 코드는 1입니다. 새 버전이 기존에 실행된 데이터베이스 스크립트를 수정하거나 삭제하면, `database` 행이 FAIL을 반환합니다：첫 정식 버전이 공개되기 전, 버전이 스키마 베이스라인을 제자리에서 재작성할 수 있으며, 이런 경우 기존 데이터베이스에서 시작할 수 없습니다. 새 버전이 추가한 versioned 스크립트가 이미 실행된 가장 최신 스크립트 뒤에 배치되지 않으면, 해당 행도 FAIL을 반환합니다; 이는 Flyway가 실행을 거부하기 때문입니다。
- `stop`은 `backup-tools` 앞에 나열된 검사를 다시 실행하며, 통과하지 못하면 어떤 프로세스도 중지하지 않습니다. `backup-tools`와 `runtime-state` 두 행은 `backup`만 제한하므로 `stop` 전에 `check`로 해당 검사를 통과시켜야 합니다. 제어면을 먼저 중지한 다음 `KillMode=process`가 해당 cgroup에 남긴 Runtime worker를 중지하고 종료를 기다린 뒤(`--timeout`, 기본 60초), 마지막으로 Harness를 중지합니다. systemd가 지정한 cgroup에서 worker를 셉니다. unified 계층에서는 직접 읽고, cgroup v1에서는 systemd 자체 계층을 읽으며, 해당 cgroup을 읽을 수 없으면 실행을 거부합니다. 새 버전을 설치한 뒤에는 `stop`이 이 검사를 건너뛰므로 `start`가 실행 상태로 남긴 제어면도 중지할 수 있습니다. JVM은 `SIGTERM`을 받으면 143으로 종료하므로, 템플릿의 `SuccessExitStatus=143`이 없는 설치된 제어면 unit은 중지 후 `failed`로 표시됩니다. `stop`은 이 사실을 설명합니다. 템플릿의 변경을 반영한 뒤 `systemctl reset-failed`로 해당 상태를 해제할 수 있습니다.
- `backup --to <새 빈 디렉터리>` 은 두 unit 모두가 중지된 상태이며 남은 worker가 없어야 합니다; 새 버전이 설치된 후에는 백업된 `from.release` 가 새 버전을 가리키게 되므로 실행을 거부합니다. 이미 존재하는 디렉터리는 비어있고 root 소유여야 합니다. 그것은 `mysqldump` 로 `database.sql` 를 기록하고, unit 내부의 `SPRING_DATASOURCE_*` 자격증명은 백업 디렉터리 외부의 임시 디렉터리에 있는 옵션 파일을 통해 전달되며 명령줄에 넣지 않습니다; `mysqldump` 은 다른 옵션 파일을 읽지 않으며, root 의 `~/.my.cnf` 로 인해 이러한 자격증명을 교체할 수 없습니다. 그것은 Runtime 상태 디렉터리의 `runtime-state.tar` 를 기록합니다; `configuration.tar` 은 unit 파일, 해당 환경 파일, Harness 자격증명 파일 및 `SPRING_CONFIG_ADDITIONAL_LOCATION` 가 가리키는 파일을 포함합니다; 그리고 `release-config.tar` 은 설치된 버전의 `config/` 와 위 파일 중 버전 디렉터리 내에 위치한 부분을 포함하며, 버전 디렉터리 내 경로대로 기록됩니다. 심볼릭 링크 형태의 파일은 링크 자체와 그가 가리키는 파일을 모두 아카이브합니다. 모든 파일은 `0600` 이며, 위치 디렉터리는 `0700` 입니다; 마지막으로 기록된 `backup.json` 은 각 파일의 체크섬, 어느 데이터베이스가 내보내졌는지, 그리고 `install` 가 이전 버전을 어디에 배치할지를 기록합니다. `--mysqldump <path>` 은 다른 클라이언트를 지정합니다; 데이터베이스가 다른 방식으로 백업된 경우 `--skip-database` 로 내보내기를 건너뜁니다. 백업이 실패하거나 `SIGINT`, `SIGTERM`, `SIGHUP` 에 의해 중단될 경우 기록된 내용과 옵션 파일을 삭제합니다. `SIGKILL` 은 아무것도 삭제하지 않으며; 남은 `${TMPDIR:-/tmp}/qwen-managed-agent-upgrade-*` 디렉터리에는 자격증명이 있으니 해당 디렉터리를 삭제하십시오.
  - `check` 와 `backup` 은 서버 자체 설정에서 Runtime 상태 디렉터리를 가져옵니다. 이들은 제어면 unit 이 서버를 실행하는 방식대로 새 버전의 서버 jar 를 실행합니다: 해당 unit 의 계정, 작업 디렉터리 및 환경을 사용합니다; `SPRING_CONFIG_ADDITIONAL_LOCATION` 가 설정되지 않았거나 비어 있으면 launcher와 동일하게 기본적으로 `config/application.yml` 를 사용합니다. 이 jar 는 서버 방식으로 Spring 환경을 준비하므로 모든 설정 파일, import 및 profile 이 적용됩니다, `SPRING_APPLICATION_JSON`, `JAVA_TOOL_OPTIONS` 에서의 시스템 속성과 relaxed binding 형태의 이름도 동일합니다; 상대 경로 디렉터리는 unit 의 작업 디렉터리를 기준으로 해석됩니다. 이는 어떤 컴포넌트도 시작하지 않으며 연결도 만들지 않습니다. 설정을 해석할 수 없거나 unit 이 launcher 에 매개변수를 전달한 경우(`systemctl` 가 출력하는 매개변수를 정확히 복원할 수 없음), `backup` 은 실행을 거부합니다, `--runtime-state <디렉터리>` 로 실제 사용 디렉터리를 지정하거나 `--runtime-state none` 로 Runtime 상태 저장을 하지 않겠다고 명시할 때까지. 상태 디렉터리 설정이 없을 경우(예: 도구 경로 배포가 활성화되지 않은 경우), `backup` 은 Runtime 상태를 아카이브하지 않으며 명확히 설명합니다.
- `install --backup <디렉터리>` 은 다른 버전의 백업, 내용이 변경된 백업 파일, 백업 후 다시 시작된 제어면, 그리고 내보낸 데이터베이스가 unit 의 `SPRING_DATASOURCE_URL` 와 다른 백업을 거부합니다. 새 버전을 `<배포 경로>-releases/<version>` 로 복사합니다(예: `/opt/qwen-managed-agent-releases/<version>`, `--releases` 로 다른 디렉터리를 지정하고 각 단계마다 동일한 값을 전달). 설치된 버전 `config/` 의 운영 파일을 소유자와 권한을 그대로 복사한 뒤, 한 번 더 rename 하여 배포 경로를 새 버전으로 가리키게 합니다. 복제본에 버전 자체의 파일(즉, `SHA256SUMS` 에 열거된 파일)은 모든 계정이 읽을 수 있도록 설정되므로, 엄격한 umask 를 사용해 압축을 풀어도 서비스 계정이 해당 버전을 실행할 수 있습니다. 첫 실행 시 설치된 디렉터리를 `<releases>/<이전 버전>` 로 이동하고 원래 위치에 링크를 남겨 unit 내부 경로가 변하지 않게 합니다. 이전 버전은 원래 위치에 남아 있습니다. 이미 존재하는 `<releases>/<version>`(예: 그곳에 직접 압축을 푼 배포 패키지)는 그 `SHA256SUMS` 가 새 배포 산출물과 동일하고 파일이 일치할 때만 사용되며, 열거된 파일도 모두 모든 계정이 읽을 수 있도록 설정됩니다; 복사가 실패하면 복제된 내용을 삭제합니다. 첫 실행이 두 번의 rename 사이에 크래시가 발생하면 배포 경로가 사라지고 옆에 `<배포 경로>.upgrade-<접미사>` 가 남습니다; 이후 각 단계마다 설치 완료에 필요한 `mv -T` 명령을 제공합니다. 다른 단계에서 kill 된 install 은 버전 디렉터리 안에 부분 복제본 `.<version>.partial-<접미사>` 를 남기거나 배포 경로 옆에 `<배포 경로>.upgrade-<접미사>` 링크, 혹은 새 버전의 `config/` 안에 운영 파일의 `.tmp-<접미사>` 복제본을 남길 수 있습니다; `layout` 행에 이들이 열거되며, 다음 `install` 실행 시 삭제됩니다. 접미사는 `install` 가 생성한 8자리 16진수이므로 운영자가 만든 `<배포 경로>.upgrade-backup` 등은 삭제되지 않습니다. 버전 설치가 완료된 뒤 다시 실행(예: 세션 중단 후)하면 `install` 가 이미 설치되었음을 알리고 `start` 실행을 권장합니다.
- `install` 이전에, 그리고 Harness 의 Broker 설정을 아래 5단계에 따라 수정해야 할 경우, `start` 은 실행을 거부합니다. 먼저 Harness 를 시작합니다(이전에 `start` 로 남겨진 실행 중인 Harness 가 있다면 재시작하여 이후 수정된 내용을 읽어들입니다). 그 다음 서비스 계정으로 unit 의 환경을 적용해 `bin/qwen-managed-agent-server --check` 를 실행하고, 성공하면 제어면을 시작하고 actuator 가 건강을 보고할 때까지 기다립니다(`--timeout`, 기본 300초; 단일 탐색 최대 대기 5초). 이 시작 과정에서 Flyway 가 스키마를 마이그레이션합니다. 제어면이 건강 이전에 종료되면 중지 및 보고되며, systemd 의 `Restart=on-failure` 가 다시 실행되더라도 동일합니다: 스키마 마이그레이션 중에 종료가 발생하면 로그를 먼저 확인하고 `start` 를 재실행하십시오; 타임아웃이 지나도 건강하지 않으면 제어면이 계속 실행되니 로그를 확인한 뒤 `verify` 를 실행하거나, 먼저 `stop` 한 뒤 다시 `start` 합니다.
  - `start` 와 `verify` 은 동일한 방식으로 Harness, 제어면 및 해당 건강 엔드포인트의 위치를 결정하므로, `server.env` 에서 보이지 않는 곳에 설정된 포트나 주소도 적용됩니다: 구성 파일, 명령줄 또는 `SPRING_APPLICATION_JSON`. Harness 의 위치는 `qwen.managed-agent.harness.base-url` 에 의해 결정됩니다. 제어면의 위치는 `server.port`, `server.address`, `server.ssl` 에 의해 결정되며, 와일드카드 주소는 루프백 인터페이스를 통해 접근합니다; 건강 엔드포인트는 Spring Boot 의 management 설정을 따릅니다: 별도로 설정된 `management.server.port` 은 해당 포트로 이동시키고, `management.server.address` 에 바인딩되며, `management.server.base-path` 아래에 위치합니다. `--server-url <url>` 은 제어면 주소를 지정하도록 변경할 수 있는데, 예를 들어 프록시 뒤에 있을 경우 건강 엔드포인트는 `<url>/actuator/health` 가 됩니다. 각 단계에서는 자신이 다이얼링할 URL만 검사합니다: 두 단계 모두 건강 엔드포인트를 탐색하고, auth mode 가 `open` 이며 `--actor` 가 제공될 때 서버가 신뢰할 수 있는 actor header 를 구성하고, `verify --tenant` 가 API 를 읽어들입니다. 포트가 0 이거나 음수이면 대기 가능한 URL 이 없으므로 해당 단계는 `--server-url` 로 지정될 때까지 실행을 거부합니다; `fetch` 가 다이얼링을 거부하는 URL도 동일하게 거부됩니다: zone 이 있는 IPv6 링크 로컬 주소, Fetch 표준이 차단하는 포트(예: 6000), 그리고 `http://` 혹은 `https://` 로 시작하지 않거나 사용자명·비밀번호가 포함된 URL(거부 메시지에서 마지막 `@` 이전에 `***` 로 표시), query 혹은 fragment 가 있는 URL(뒤에 붙은 경로가 포함), 혹은 기타 `@`(숫자로 시작하는 비밀번호의 나머지 부분일 수 있음; 경로의 `@` 은 `%40` 로 작성) 가 있는 `--server-url`, `check` 도 같은 방식으로 `--server-url` 를 판단합니다; 마찬가지로 `start` 은 `http` 혹은 `https` 가 아닌 Harness URL을 거부합니다; Harness 가 활성화된 경우 서버 Harness 커넥터가 허용하지 않는 값도 거부합니다, 즉 hostname 을 포함하지 않은 `http` 혹은 `https` URL, 혹은 자격증명·query·fragment 가 포함된 URL; 판단 방식은 서버가 `java.net.URI` 로 읽을 때와 동일하므로 밑줄이 있는 호스트명도 거부됩니다. 설정을 해석할 수 없을 때는 `start`가 간단한 `http` 혹은 `https` URL만 허용합니다: 호스트는 `java.net.URI` 와 `fetch` 가 동일한 결과를 반환해야 하며, 포트는 다섯 자리 이하, 경로는 URI 문자만 포함하고 나머지는 preflight 판단에 맡깁니다. 건강 엔드포인트가 UP 을 보고하지 않을 경우 `start` 와 `verify` 가 마지막 응답을 제공합니다; 인증서가 로컬에 신뢰되지 않을 때 실행 명령에 `NODE_EXTRA_CA_CERTS` 를 지정해 CA 를 가리킵니다. 설정을 해석할 수 없거나 unit 이 launcher 에 매개변수를 전달하면, `server.env` 에 제시된 URL을 사용하고 한 줄 설명을 출력합니다.
- `verify` 은 동일한 방식으로 `--check --online` 을 실행하고 actuator 를 읽으며, 최대 `--timeout` (기본 300초) 동안 응답을 기다립니다. `--tenant <id>` 를 지정하면 `--turn` 가 Session 을 생성하기 전에 해당 테넌트의 최근 Session 및 해당 Item 을 읽어옵니다; `--turn` 은 Session 을 생성하고 하나의 Turn 이 완료될 때까지 대기하는데, 이는 모델을 호출하고 `5xx` 응답이나 연결 중단을 만나면 계속 폴링합니다; Session 읽기를 건너뛸 경우 `turn` 행에 그 사실이 명시됩니다. 모든 요청은 `--timeout` 을 초과하지 않으며, actor 가 없는 요청은 Workspace 외의 Session만 열거할 수 있습니다; `--actor <id>` 은 `QWEN_MANAGED_AGENT_TRUSTED_ACTOR_HEADER` 로 지정된 요청 헤더에 actor 를 추가합니다. `verify` 은 `backup` 방식으로 Runtime 상태 디렉터리를 읽어 인증 모드를 확인합니다; 서명 인증을 사용하면 두 항목 모두 건너뛰며, 엔트리에서 Session 을 읽어야 합니다.

이 명령은 unit 을 시작하고 중지만 할 뿐, 엔트리 트래픽을 중지하거나 Qwen Code 를 설치하거나 환경 파일·unit 파일을 수정하지 않으며 어떠한 버전도 삭제하지 않습니다. `check` 은 unit 템플릿에 변동이 있을 경우, `start` 이전에 변동을 설치된 unit 에 동기화하고 `systemctl daemon-reload` 를 실행하라고 알립니다.

#### 수동 절차

다른 레이아웃은 아래 단계에 따라 수행합니다. systemd 레이아웃에서는 명령이 `stop`, `backup`, `install`, `start`, `verify` 를 차례로 실행하고, `check` 가 운영자를 위한 단계들을 해당 위치에 출력합니다: 엔트리 트래픽 중지 및 복구, 5단계에서 Qwen Code 설치 및 `harness.env` 수정, 그리고 변동된 unit 템플릿을 설치된 unit 에 동기화합니다.

1. 새 압축 파일을 다운로드하고 검증한 뒤, 새·구 두 개의 manifest 를 읽습니다. 변경된 운영을 배포하기 전에 새로운 Qwen Code/Harness, Java, 프로토콜 및 데이터베이스 요구사항을 확인합니다.
2. 새로운 엔트리 허용을 중지하고 기존 drain 프로세스를 따라 이미 허용된 작업이 완료·정산될 때까지 기다립니다.
3. MySQL, Runtime 상태 디렉터리, 전체 Runtime credential key ring, 운영자가 보유한 `server.env` 와 `harness.env`, 그리고 정확한 이전 버전 배포 산출물을 백업합니다. 배포 산출물 업그레이드 동안 credential key 를 교체하지 마세요. `server.env` 를 로드한 뒤 `bin/qwen-managed-agent-admin resolved-configuration` 를 실행하면 구성에서 파생된 Runtime 상태 디렉터리를 출력할 수 있습니다.
4. Java 서비스와 Hosted Harness 를 중지하고 Workspace 와 durable Runtime state 를 보존합니다. 패키지와 함께 제공되는 제어면 unit 은 `KillMode=process` 를 사용하며, `systemctl stop` 은 Runtime worker 를 종료하지 않습니다; 새 버전을 시작하기 전에는 먼저 `systemctl kill --kill-whom=all -s TERM qwen-managed-agent-server` 로 회수합니다.
5. manifest 와 일치하는 Qwen Code/Harness 를 설치하고 기존 token 과 capability digest 를 사용해 시작합니다. 도구 경로의 호스트는 먼저 `harness.env` 내의 `QWEN_HOSTED_HARNESS_BROKER_ARGS` 행을 `QWEN_MANAGED_RUNTIME_BROKER_URL` 와 `QWEN_MANAGED_RUNTIME_BROKER_TOKEN` 로 교체해야 합니다: 해당 행을 읽는 구성 요소가 더 이상 없으며, 교체하지 않으면 Harness 시작 시 Broker 가 없어집니다. `server.env` 가 Harness 를 활성화하고 `harness.env` 를 자격증명 파일(bootstrap 으로 생성된 파일) 로 지정했다면, `server.env` 에서 `QWEN_MANAGED_AGENT_RUNTIME_BROKER_TOKEN` 를 삭제해야 합니다: 이후 제어면은 `harness.env` 로부터 token 을 읽으며, 두 파일이 모두 존재하면 시작이 거부됩니다. 이전 버전 배포 산출물은 이 두 새로운 키를 읽지 않으므로, 삭제된 token 이 없으면 Broker 가 시작되지 않으며, 따라서 이전 버전으로 롤백할 때는 3단계 백업에서 이 두 파일을 복원해야 합니다. 새 버전 배포 산출물의 `--check` 은 `workers` 행에 아직 살아 있는 worker 를 열거합니다; 여기서는 오프라인 모드로 실행하십시오—서비스가 여전히 중지된 상태이고 Harness 가 시작된 상태—왜냐하면 온라인 모드에서 지속적 모드의 Broker 가 해당 행을 SKIP 하게 만들기 때문입니다.
6. 동일한 데이터베이스와 durable 구성을 사용해 새 `bin/qwen-managed-agent-server` 를 시작하고 Flyway 로 스키마를 전방 마이그레이션합니다.
7. actuator 가 정상적으로 건강 검사를 통과하도록 요구하고, 기존 Session 과 히스토리를 읽은 뒤 새로운 무도구 Turn 을 완료합니다. 이후에야 엔트리 트래픽을 복구할 수 있습니다. 모든 선택적 도구 capability 는 재인증 후에만 활성화될 수 있습니다.

데이터베이스 다운그레이드는 지원되지 않습니다. 트래픽 복구 전에 시작하거나 검증에 실패한 경우, 설정을 수정하고 동일한 아티팩트를 다시 시도해야 합니다. manifest에 선언된 오래된 스키마 범위의 버전으로 되돌리려면, 새로운 쓰기를 받기 전에 업그레이드 이전의 데이터베이스와 Runtime-state 백업을 동시에 복구해야 합니다; 이전 서버가 이미 마이그레이션된 데이터베이스에서 직접 실행될 수 있다고 가정해서는 안 됩니다. 이전 버전 배포 아티팩트로 되돌리는 모든 작업은 동일한 백업에서 `server.env`와 `harness.env`를 복구해야 하며, 5단계에서 새로운 버전이 이들을 덮어썼기 때문입니다.

위 명령으로 생성된 백업을 사용할 때, 두 유닛이 모두 중지된 상태에서 다음 단계에 따라 이전 버전으로 되돌립니다. 꺾쇠 괄호 안의 이름은 `<backup>/backup.json`의 필드입니다. 두 줄 `mysql`은 처음 `config/mysql-setup.sql`를 실행한 관리자 계정으로 실행합니다: 아래와 같이 데이터베이스 호스트에서 실행합니다; 데이터베이스가 원격 호스트에 있는 경우, `-h <datasource.host> -P <datasource.port>`와 해당 계정의 자격 증명을 추가합니다. `files` 목록에 없는 아카이브는 해당 행을 건너뜁니다; `database`가 `skipped`인 경우 두 행 `mysql`을 건너뛰고, 처음에 백업한 데이터베이스 방식으로 복구합니다.

```bash
mysql -u root -e 'DROP DATABASE <datasource.database>'
mysql -u root < <backup>/database.sql   # 데이터베이스를 다시 생성
tar -C <runtimeState> --numeric-owner -xpf <backup>/runtime-state.tar
tar -C / --numeric-owner -xpf <backup>/configuration.tar
tar -C <from.release> --numeric-owner -xpf <backup>/release-config.tar
ln -sfn <from.release> <distribution>
systemctl daemon-reload
systemctl start <harness.unit> <server.unit>
```

Runtime 상태 디렉터리에 압축을 풀기 전에 해당 디렉터리를 먼저 비웁니다. `release-config.tar`를 직접 오래된 버전 디렉터리에 압축 해제하고, `<distribution>`를 거치지 않습니다: `ln` 행을 실행하기 전에 여전히 새 버전과 연결되어 있습니다. 새 제어면이 데이터베이스와 스키마 불일치로 인해 시작을 거부하면, 아무 마이그레이션도 수행되지 않으므로 링크와 파일만 복구하면 됩니다.

<a id="runtime-credential-key-rotation"></a>

### Runtime credential key 교체

credential key 교체와 배포 아티팩트 업그레이드는 별도로 수행하십시오. 먼저 데이터베이스와 현재 키를 백업하고, 새로운 active key pair를 구성한 다음, 이전 key pair를 `previous-credential-keys` 아래에 보관합니다:

```yaml
qwen:
  managed-agent:
    runtime-broker:
      credential-key-id: reference-v2
      credential-key: <base64-encoded-32-byte-v2-key>
      previous-credential-keys:
        '[reference-v1]': <base64-encoded-32-byte-v1-key>
```

각 매핑 키를 `[ ... ]` 형식으로 작성하십시오. Spring의 관대 바인딩은 일반 키——`legacy/v1`, `legacy:v1` 또는 `legacy v1`와 같은 ID가 YAML에서 따옴표 유무에 관계없이 `legacyv1`로 바인딩됩니다——이로 인해 ring이 영구적인 key ID와 매치되지 않게 됩니다: 키가 설정되어 있어도 해당 ID에 기록된 레코드는 읽을 수 없습니다. 대괄호 형태는 key ID를 그대로 보존할 수 있습니다.

단일 Java control plane을 재시작하고 기존 binding이 로드되는지 검증한 뒤, 새로운 binding 레코드가 `reference-v2`에 기록되는지 확인합니다. 새로운 secret은 active key만 사용하고, 기존 레코드는 기존에 기록된 key ID로 암호화됩니다. 서버는 읽을 때 기존 레코드를 재암호화하지 않으며, 아직 참조 중인 키를 삭제하면 해당 레코드를 읽을 수 없게 됩니다.

`reference-v1`를 더 이상 영구 레코드가 참조하지 않을 때만 해당 키를 퇴장시킬 수 있습니다.
Runtime binding, 완전한 Session 모델 구성 및 확장 구성 모두 키 ID를 저장합니다.
바이트 단위로 이러한 ID를 비교하여 대소문자나 악센트 차이로 인해 여전히 참조되는 키가 숨겨지는 것을 방지합니다:

```sql
SELECT DISTINCT credential_key_id AS key_id
FROM ma_runtime_binding WHERE credential_key_id IS NOT NULL
UNION
SELECT DISTINCT runtime_credential_key_id AS key_id
FROM ma_runtime_binding WHERE runtime_credential_key_id IS NOT NULL
UNION
SELECT DISTINCT CAST(model_config_key_id AS BINARY) AS key_id
FROM ma_session WHERE model_config_key_id IS NOT NULL
UNION
SELECT DISTINCT CAST(encryption_key_id AS BINARY) AS key_id
FROM ma_extension_settings WHERE encryption_key_id IS NOT NULL;
```

쿼리 결과는 영구 레코드가 여전히 필요로 하는 키 ID를 나열합니다. 결과에 나타나는 모든 키는 계속 구성되어야 하며, `reference-v1`가 더 이상 나타나지 않을 때만 해당 키를 퇴장시킬 수 있습니다.

Session 모델 구성은 생성 시에만 기록되며, Session을 종료하거나 삭제해도 관련 행은 보존됩니다; 확장 구성도 이력 수정을 보관합니다. active key를 전환해도 이러한 레코드가 재암호화되거나 제거되지 않으며, 레코드가 존재하는 한 오래된 키 ID는 결과에 계속 나타납니다. 이 절차는 재암호화 또는 물리적 삭제 단계를 제공하지 않으므로, 필요한 키는 유지하고 검증을 통과하기 위해 영구 레코드를 삭제하지 마십시오.

해당 key ring은 매핑 구조이며, `QWEN_MANAGED_AGENT_*` 환경 변수로 제공할 수 없습니다: 관대 바인딩은 환경 변수 형태를 조용히 파싱하여 빈 ring 또는 키명 오류 ring으로 만들고, 시작 시 오류를 발생시키지 않습니다. `previous-credential-keys`은 `config/application.yml`에 설정됩니다. 배포 아티팩트는 패키지와 함께 `config/application.example.yml`를 제공하며, 두 시작 스크립트는 해당 파일이 존재할 경우 `SPRING_CONFIG_ADDITIONAL_LOCATION=file:<배포 아티팩트 루트 디렉터리>/config/application.yml`를 내보냅니다. 따라서 로드 위치는 더 이상 프로세스 작업 디렉터리에 의존하지 않으며, 명령 위치 매개변수에 옵션을 삽입하지도 않습니다. 해당 변수가 이미 설정되어 있으면 시작 스크립트는 원래 값을 유지합니다. 환경 변수만 의존하는 배포는 빈 ring으로 시작되므로, 이전 키가 구성되지 않은 상태에서 `credential-key-id`를 교체하면 기존 키로 기록된 레코드를 읽을 수 없게 됩니다. 명시적인 `--spring.config.additional-location` 명령줄 인자는 이 환경 변수 기본값보다 우선합니다; 두 값이 동시에 존재하면 명령줄 값이 적용되고, 패키지에 포함된 `config/application.yml`는 로드되지 않습니다.

`operator-recovery` 엔트리와 서버는 동일한 active pair와 `previous-credential-keys` 매핑을 읽습니다. 그 시작 스크립트도 `config/application.yml`를 로드합니다; 파일이 다른 위치에 있을 경우 `SPRING_CONFIG_ADDITIONAL_LOCATION=file:<절대경로>/application.yml`을 설정합니다. 새 키를 active로 유지하고, 영구 기록이 여전히 참조하는 모든 오래된 키를 보존합니다. CSI/마이그레이션 유지 엔트리(CSI Hosted 프로브 포함)는 여전히 단일 credential key pair만 읽습니다; 이러한 엔트리는 암호화 대상 바인딩의 키를 active pair로 사용하여 시작합니다.

키링 구성이 성공하면, 서버와 복구 엔트리는 각 protector 인스턴스에 대해 한 번씩 파싱된 active ID와 configured IDs를 기록합니다. 이러한 ID는 암호문과 함께 저장된 비밀이 아닌 식별자이며; 진단은 JSON 이스케이프 제어 문자와 비 ASCII 문자, 공백 및 대소문자를 보존하며 키 자료, 암호문 또는 토큰을 절대 포함하지 않습니다. 롤링 이후 배포 전에, configured IDs를 퇴거 쿼리에서 반환된 정확한 ID와 대조해야 합니다. 키 사용 불가 오류는 requested, active 및 configured IDs를 동시에 제공하여 조용히 정리되었거나 오타가 있는 매핑을 찾는데 도움을 주며, 비밀이 유출되는 것을 방지합니다. 이러한 진단은 모든 영구 기록이 복호화될 수 있음을 증명하지 못합니다.

### 운영 복구

`bin/qwen-managed-agent-operator-recovery` 독립 패키지된 recovery 엔트리를 시작합니다. recovery 전용 환경을 설정하지 않는 한, 이 엔트리는 닫힌 상태를 유지하며 HTTP 서비스나 worker를 시작하지 않습니다. `docs/hosted-workspace-recovery.zh-CN.md`를 엄격히 따릅니다; 물리적 중지를 추정해서는 안 되며, durable row를 삭제하여 보안 울타리를 제거해서도 안 됩니다.

## 범위 경계

이 배포 결과물은 다중 Java 제어면, 호스트 간 인계, 공개 CSI, Kubernetes 퇴역, public Shell, v2 광고 또는 안정적인 운영 지원을 인증하지 않습니다. 이러한 기능은 별도의 증거를 공개해야 합니다.
