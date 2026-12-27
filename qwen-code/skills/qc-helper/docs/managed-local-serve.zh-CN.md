# 로컬 실행 Managed Session

[English](managed-local-serve.md) | [한국어](managed-local-serve.zh-CN.md)

Managed 로컬 모드는 영구 임베디드 H2 데이터베이스를 사용합니다. 로컬에 Java 21을 설치한 후, 최초 Managed
시작 시 일치하는 Java 서비스 JAR를 자동으로 다운로드합니다. 로컬 Qwen의 Node를 재사용하여,
Hosted Harness, 네이티브 worker 엔트리 및 프로덕션 WebShell을 사용합니다. 사용자는 MySQL, Docker를 설치할 필요가 없습니다,
Maven 또는 systemd도 필요 없습니다. 선택적인 사전 설치 완전 runtime은 Java를 포함합니다; 기본 다운로드와 경량 버전은 로컬에
Java 21。

이 모드는 실험 단계이며, arm64, x64용 네이티브 macOS와 Linux를 지원합니다. 각 플랫폼별로
수락 결과를 기록합니다; 패키징 대상이 존재한다고 해서 해당 플랫폼이 E2E를 통과했다는 뜻은 아닙니다. Managed runtime archive
아래와 같이 명시적으로 빌드해야 합니다; 일반 CLI 패키지는 Java 페이로드를 포함하지 않습니다. 선택적인 완전 Managed
standalone archive는 모든 구성 요소를 포함합니다.

## 시작 및 중지

먼저 Managed 로컬 지원이 포함된 Qwen 버전을 사용합니다. 구버전은 CLI를 업그레이드하고, runtime만 설치해야 합니다
시작기를 보완할 수 없습니다. Java 21을 설치하고, `JAVA_HOME`를 그 home으로 지정하거나 실행 파일을
PATH에 두고, 다음을 실행합니다:

```sh
qwen serve --managed --open
```

애플리케이션 데이터를 생성하거나 서비스를 시작하기 전에, Qwen은 Java 21을 확인하고 공식 알리클라우드 OSS 배포 이미지에서 다운로드합니다
`qwen-managed-agent-server-<cli-version>.jar` 및 해당 검증 파일을, 실패 시 동일한 GitHub
Release로 되돌립니다. 검증 후 완전 runtime을 원자적으로 설치합니다
`<Qwen home>/managed-runtime/<cli-version>/<platform>-<arch>/`. 이후 시작은 직접
캐시를 사용하며, 네트워크 연결이 필요 없습니다. 일반 Qwen 명령은 다운로드를 트리거하지 않습니다. 서비스 JAR만 다운로드하고, Java는 설치하지 않으며,
또한 Maven을 실행하지 않습니다. 일치하는 버전이 아직 출시되지 않았거나 다운로드에 실패한 경우, 애플리케이션 데이터나 서비스 서브프로세스를 생성하지 않습니다.
나중에 다시 시도하거나, 일치하는 runtime을 사전 설치할 수 있습니다.

오프라인 사용이나 Java와 함께 사용하려면, 배포 빌더에게 일치하는
`qwen-code-managed-runtime-<platform>-<arch>.tar.gz` 및 그 `.sha256` 파일을, 시작 전
검증하고 압축을 풉니다:

```sh
shasum -a 256 -c qwen-code-managed-runtime-darwin-arm64.tar.gz.sha256
mkdir -p "${QWEN_HOME:-$HOME/.qwen}"
tar -xzf qwen-code-managed-runtime-darwin-arm64.tar.gz -C "${QWEN_HOME:-$HOME/.qwen}"
qwen serve --managed --open
```

archive는 `<Qwen home>/managed-runtime/<cli-version>/<platform>-<arch>/`에 설치됩니다.
Qwen은 버전 및 플랫폼에 정확히 일치하는 디렉터리를 자동으로 찾습니다. runtime은 이제 별도의 Node, CLI,
Harness, worker 또는 WebShell 설치도 포함하지 않습니다.

보다 작은 오프라인 payload가 필요할 경우, `qwen-code-managed-runtime-lite-<platform>-<arch>.tar.gz`를 선택하고,
동일한 방법으로 검증하고 압축을 풀며, 서비스 JAR와 manifest만 포함합니다. 새로운 버전/플랫폼 디렉터리에서
그 중 하나의 버전을 설치하고, 경량 버전과 Java 포함 버전을 겹쳐 풀지 마십시오. 경량 시작기는 JAVA_HOME이
비어 있지 않을 경우 `JAVA_HOME/bin/java`를 사용하고, 그렇지 않으면 PATH에서 첫 번째 실행 가능한 `java`를 선택합니다. 요구사항은
버전은 정확히 Java 21이며, 애플리케이션 상태를 생성하기 전에 실제 실행 파일을 확인합니다. JAVA_HOME 설정이 잘못된 경우
경로에 다른 사용 가능한 Java가 있더라도 바로 오류가 발생합니다. 예를 들어:

```sh
JAVA_HOME=/absolute/java-21-home qwen serve --managed --open
```

macOS의 JAVA_HOME은 일반적으로 `Contents/Home` 로 끝납니다. Java가 없거나 버전이 호환되지 않을 경우, 다운로드 중에
JAR를 다운로드하기 전에 설치/구성 오류를 알리며, Qwen은 Java를 다운로드하지 않습니다. Java 버전은 항상 자체 Java를 사용하고, payload
손상된 경우에도 로컬 Java로 되돌리지 않습니다.

전체 `qwen-code-managed-local-<platform>-<arch>.tar.gz` 를 사용해도 되며, 압축을 푼 후 실행합니다.
`./qwen-code/bin/qwen serve --managed --open`。

앱이 `127.0.0.1:4170` 를 리슨합니다. `--port 0` 를 사용해 빈 포트를 선택하거나 고정 포트를 지정할 수 있습니다.
터미널을 열어 두세요; Ctrl+C 를 누르면 일반 daemon, Java 서비스 및 Harness가 종료됩니다. 운영 배포는 직접 사용할 수 있습니다
systemd, 이 명령은 systemd에 의존하지 않습니다.
공개 포트가 사용 중이면 일반 daemon이 인접 포트에서 제한된 재시도를 수행하므로, 런처가 실제로 출력한
브라우저 주소를 사용하세요.

이 명령은 일반 daemon과 Managed Agent를 동시에 시작합니다. 동일한 WebShell에서 기존의
통합 작업 공간 내비게이션이 일반 작업 공간과 관리된 작업 공간 및 해당 세션을 동시에 표시하며, 관리된 작업 공간은 표시가 포함됩니다. 이제 실행 방식 탭을 제공하지 않으며, "새 세션"은 선택된 작업 공간이나 현재 세션을 따릅니다. Local 세션은 명령으로 시작 디렉터리를 사용하고, Managed 세션은 애플리케이션이 만든
Workspace 또는 명시적으로 가져온 로컬 프로젝트를 사용합니다. 두 종류는 인증이 필요한 브라우저 origin을 공유하므로 더 이상 daemon 명령을 실행하거나
두 번째 페이지를 열 필요가 없습니다.

"작업 공간 추가"에서 제출 전에 "로컬(daemon)" 또는 "관리됨(Managed Agent)"을 선택할 수 있습니다,
기본값은 현재 세션이 속한 서비스와 따라갑니다. 작업 공간 행과 "새 세션"은 해당 서비스를 표시하며, 새로운 세션은 선택된
작업 공간을 상속받습니다. 기존 daemon의 SSH 작업 공간 지원은 여전히 사용 가능하며, Managed SSH 등록은 아직 이
통합 팝업에 통합되지 않았습니다.

터미널은 token fragment가 포함된 브라우저 주소를 출력하므로 이를 로컬 비밀번호처럼 사용하세요. 브라우저는 매번
API 요청에 token을 포함하고, Java 서명 키와 내부 자격 증명은 브라우저에 전달되지 않습니다. 리스닝은 오직 loopback에만 제한됩니다.
그래픽 UI가 없을 경우 `--open` 를 생략하고, 해당 머신에서 출력된 주소를 열거나 직접 인증 터널을 사용하세요.

통합 애플리케이션은 현재 로컬 loopback 페이지를 지원합니다. 전체 인터페이스에 기존의 Mobile access / Local Control
엔트리는 아직 Managed boot에 통합되지 않았으며, 페어링된 LAN 리스닝으로는 이 통합 페이지를 열 수 없습니다. 모바일 공유는
추후에 별도로 통합될 예정이며, 일반 daemon은 기존 Local Control 동작을 계속 유지합니다.

Harness는 정상적인 Qwen 모델 구성과 provider 자격 증명을 사용합니다. 첫 번째 프롬프트를 보내기 전에,
일반 Qwen CLI 절차에 따라 모델을 구성합니다. 파일 및 Shell은 `default` 승인 모드를 사용하며, 승인 필요
작업은 Managed UI에서 승인 대기 상태가 됩니다.

재시작 후 기존 세션을 계속할 때, 원래 SQL writer의 임대가 만료될 때까지 기다려야 할 수 있습니다(기본 60초).
원래 데이터 디렉터리를 유지하고, 이후 다시 시도하세요; 재시작 프로세스는 소유권을 삭제하지 않습니다.

## Workspace와 지속 데이터

개인 데이터 디렉터리는 기본적으로 `<Qwen home>/managed-local`이며, 일반적으로
`~/.qwen/managed-local`. 덮어쓸 수 있습니다:

```sh
qwen serve --managed --managed-data-dir /absolute/private/data --open
```

디렉터리는 모든 Git 작업 트리 외부에 있어야 하며, 매번 하나의 런처만 사용할 수 있고, Java는 독점적인
데이터베이스 파일 잠금을 보유합니다. 개인 서비스 포트와 자격 증명은 재시작 간에 안정적이며, 개인 포트가 다른 애플리케이션에 의해 사용 중일 경우
시작이 거부됩니다; 새로운 데이터 디렉터리를 사용하거나 충돌 서비스를 중지하고, 영구적인 사실을 직접 수정하지 마세요.

시작은 기존 멱등 Workspace API를 통해 애플리케이션 관리 기본 Workspace와 OWNER 권한을 생성합니다.
이미 존재하는 로컬 프로젝트를 사용할 때는 “작업 공간 → 기존 디렉터리 선택”을 열고, 탐색하거나 절대 경로를 입력한 후 추가합니다.
폴더를 추가합니다. 서비스는 자동으로 OWNER 권한을 부여하고, 기존 파일은 원래 위치에 유지되며, 새로운 작업은 선택된 프로젝트에서 시작됩니다. 새 가져오기는 외부 디렉터리를 공유하는 것으로, 독립적인 로컬 인스턴스가 동일한 프로젝트를 가져올 수 있고, 상위 디렉터리를 넘겨줄 필요가 없으며 기존 전역 저장소 태그를 교체하지도 않습니다. 상위 디렉터리는 각 인스턴스 내에서 공유되는 내비게이션 및 worktree 레이아웃 경계로 계속 사용됩니다. 빈 Workspace를 생성할 수도 있습니다.

시작 디렉터리는 여전히 Local 세션에 사용되며 자동으로 가져오지는 않습니다. Managed 로컬 모드는 계속해서 거부합니다
`--workspace`, 인터페이스에서 프로젝트를 선택하십시오. 새로 가져온 인스턴스의 개인 메타데이터는 `runtime/imported-projects/<storage ID>/.qwen-managed-storage.json`에 위치하며 전체 Managed 데이터 디렉터리와 함께 보존해야 합니다. 기존 가져오기 및 애플리케이션 자체 저장소는 이전의 태그 계약을 유지하므로 해당 태그를 편집, 삭제, stash 또는 커밋하지 마세요. 가져온 프로젝트 파일은 개인 Managed 데이터 디렉터리 외부에 있어 별도로 백업해야 합니다.

공유 프로젝트는 여러 독립 터미널과 동일한 편집 충돌을 담당하게 되므로, 편집을 격리할 때는 독립 worktree를 사용해야 합니다. 새 공유 가져오기는 전체 스토어 마이그레이션, 물리 복구 및 전용 파일 이력 rewind를 지원하지 않으며; 이 인스턴스 자체 Runtime 프로세스 복구는 여전히 사용할 수 있습니다. 초기 가져오지는 자동 변환되지 않습니다. 참고: [공유 프로젝트 설계](../design/2026-10-28-managed-local-shared-projects.zh-CN.md).

Local 세션 히스토리는 일반 Qwen 스토리지를 계속 사용하며, Managed 데이터 디렉터리와는 별도로 관리되고, Managed만 백업합니다.
디렉터리에는 Local 세션 히스토리가 포함되지 않습니다.

데이터 디렉터리를 전체적으로 저장하십시오, 포함하여 `state.json`, `database/`, `runtime/`, `worker-home/`
그리고 `workspaces/`. 파일 시스템 백업 전에 먼저 활성 작업을 완료하거나 취소하고, 관련 Session을 종료한 뒤
애플리케이션을 중지합니다. 기존 지속 worker는 제어면을 종료한 후에도 계속 존재할 수 있으며, 모든 Workspace가
작성자가 중지되었는지 확인해야 합니다. 실행 결과가 알려지지 않은 경우, 오프라인 백업 전에 기존 소유자의 복구 절차를 먼저 완료해야 합니다.
자격 증명, 데이터베이스, worker 이력 및 Workspace 신원은 동일한 설치에 속하므로, 일부 데이터만 복구하는 경우
복구 연결이 차단될 수 있습니다. 시작 시에는
손실된 태그를 재구성하거나 손상된 자격 증명을 교체하지 않으며, 서비스 진단 로그는 `logs/`에 위치합니다.

macOS는 원시 worker와 동일한 시스템 시작 내에서의 지속적인 인수를 지원합니다. 로컬 런처는 여전히 신뢰를 비활성화합니다
전체 머신 재시작 복구. 알 수 없는 도구 결과는 기존 소유자 복구 규칙을 그대로 따르며, 무작위 재생하지 않습니다. 이 모드는
로그인 시 자동 시작 또는 노트북 절전 방지 기능을 추가하지 않습니다.

## 빌드 배포 패키지

다음 명령은 배포 빌더를 위한 것이며 최종 사용자는 실행할 필요가 없습니다. Node 22+, Java 21, Maven을 사용합니다
3.8.9+ 동일 소스 코드에서 CLI와 Java 서비스를 빌드합니다:

```sh
corepack pnpm install --frozen-lockfile
npm run build
npm run typecheck
npm run bundle
npm run prepare:package
mvn -f packages/sdk-java/qwencode/pom.xml -DskipTests -Dgpg.skip=true install
mvn -f packages/managed-agent-server/pom.xml verify
npm run package:managed-runtime -- \
  --target darwin-arm64 \
  --server-jar packages/managed-agent-server/server/target/qwen-managed-agent-server-0.1.0-alpha-exec.jar \
  --jre-home /verified/java-21-home \
  --out-dir /output/managed-runtime
```

runtime 빌더는 일치하는 서비스 JAR, Java runtime 및 현재 checkout에 있는 CLI 버전만 요구합니다,
컴파일된 CLI 리소스나 Node 아카이브에 의존하지 않습니다. 기본 출력은
`packages/managed-agent-server/server/target/managed-runtime`, CLI의 `dist/` 리소스 트리 안에 위치합니다
외부입니다. runtime 아카이브와 별도의 `.sha256`를 출력합니다
파일. 일반 CLI는 독립적으로 빌드 및 배포됩니다.

경량 runtime을 빌드할 때는 동일한 서비스 JAR를 사용하고, `--without-jre`를 `--jre-home` 대신 사용합니다:

```sh
npm run package:managed-runtime -- \
  --target darwin-arm64 \
  --server-jar packages/managed-agent-server/server/target/qwen-managed-agent-server-0.1.0-alpha-exec.jar \
  --without-jre \
  --out-dir /output/managed-runtime
```

`qwen-code-managed-runtime-lite-darwin-arm64.tar.gz`와 그 체크섬을 출력하고, 경량 빌더는
Java 입력이 필요하지 않습니다. 또한 선택적인 전체 배포 패키지를 빌드할 수도 있습니다:

```sh
npm run package:standalone -- \
  --target darwin-arm64 \
  --node-archive /verified/node-v22-darwin-arm64.tar.gz \
  --managed-server-jar packages/managed-agent-server/server/target/qwen-managed-agent-server-0.1.0-alpha-exec.jar \
  --managed-jre-home /verified/java-21-home \
  --out-dir /output/managed-local
```

전체 해제된 runtime home을 전달하고, 여기에는 `bin/java`, `lib/modules`, `release` 및
`legal/`. macOS JRE는 이를 `Contents/Home`에 둘 수 있습니다. 빌더는 Java 주 버전을 확인하고,
운영 체제와 아키텍처를 확인하며, 라이선스를 보존하고 payload 매니페스트에 서비스 SHA-256 및 일치하는
CLI 버전을 기록합니다. 완전한 standalone은 `lib/managed-runtime/`를 사용하고 `SHA256SUMS`를 출력합니다.
빌드 전에 runtime 입력의 배포자 체크섬을 검증해야 합니다. Windows와 Bun Managed 실행은 거부하며,
런처는 Node 22+를 요구합니다.

runtime 위치를 명시적으로 선택해야 할 경우, 다음을 설정할 수 있습니다
`QWEN_MANAGED_LOCAL_RUNTIME_DIR=/absolute/managed-runtime`, 로컬 CLI가 사용하도록 합니다
직접 `manifest.json`, `server.jar`(Java 버전 포함, `jre/`도 포함) 디렉터리를 포함합니다. 이는 인접 payload와
Qwen home 아래의 버전 관리 설치보다 우선합니다. 인접 payload가 존재할 경우, Qwen home 설치보다 우선합니다.
선택된 payload가 유효하지 않거나 불완전할 경우 다른 것을 사용하지 않습니다. 명시적으로 선택된 payload가 없거나, CLI
버전, 플랫폼, Java 주 버전, 서비스 체크섬이 일치하지 않을 경우, 서브 프로세스 시작 전에 실패합니다. 기본적으로는
캐시 누락 시 JAR 설치가 트리거되고, 손상된 payload가 있으면 교체되지 않습니다. 애플리케이션 시작 시 Maven을 절대 실행하지 않습니다.

## 최초 사용 JAR 배포

`Release Managed server runtime` 워크플로는 공개된 CLI 릴리스 태그에서 빌드되며, 사용합니다
동일 소스 코드 수정본의 SDK와 서비스를 사용합니다. 수동 실행은 반드시 `main`에서 시작해야 하며, 기본은 dry-run입니다. 이는 검증합니다
CLI와 Java 모듈을 검증하고, `central-release` 프로파일을 빌드하며, JAR와 체크 파일을 보관합니다
워크플로 아티팩트이며, 공개 저장소를 수정하지 않습니다. 워크플로는 `-exec.jar` 빌드 산출물을 우선 선택하고,
구 태그에 대해 주 JAR로 롤백합니다; 공개된 버전화 JAR 이름은 변하지 않습니다.

dry-run 검증 후, 배포 운영팀은 보호된 `production-release` 환경을 통해,
동일 태그와 `dry_run=false`를 사용해 실행합니다. 워크플로는 서비스 제품 버전을 CLI 버전으로 설정하고,
검증된 실행 가능한 JAR와 그 `.sha256`를 해당 GitHub Release와 기존 버전화 OSS에 배포합니다
이미지와 두 개의 공개 다운로드 채널의 제품을 임시 바이트와 대조합니다. 기존 제품을 바이트 단위로 비교하여 절대로
다른 내용으로 교체하지 않습니다. 공개된 CLI release 이벤트도 자동으로 이 워크플로를 실행합니다.

runtime 배포는 기존 OSS 업로드 자격 증명과 GitHub release 권한을 필요로 하며, Central 발행 자격 증명이나
GPG 개인 키가 필요하지 않으며, 서비스 좌표가 Central에 존재하는지 탐지하지 않고, Central에 발행하거나 완료를 기다리지 않습니다.
Maven은 여전히 SDK와 서비스의 빌드 및 완전 검증을 담당하며, 정상적인 의존성 해결은 변하지 않습니다.
Maven 제품에 서명을 발행해야 할 경우, 기존 `central-release`
프로파일을 독립적으로 사용할 수 있습니다; 이 작업은 runtime 전달을 차단하지 않습니다.

CLI는 OSS/GitHub에서 다운로드하고, Maven Central에서 다운로드하지 않으며, 사용자가 SDK를 별도로 해석하도록 요구하지도 않습니다:
실행 가능한 서비스 JAR는 해당 Java 의존성을 포함합니다. CLI release와 정확히 일치하는 runtime 산출물이 이미 존재해야 하며,
첫 다운로드에서만 성공합니다. 이 PR의 로컬 검증은 이러한 산출물을 발행하지 않으며, 운영 배포 환경을 우회하지도 않습니다.

소유권 경계와 수락 조건은 이중 언어 [설계 문서](../design/2026-10-20-managed-local-serve.zh-CN.md)에서 확인하십시오,
운영자를 위한 MySQL 배포는 [Java 서비스 참고](../../packages/managed-agent-server/README.md)를 보십시오.
