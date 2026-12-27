# Hosted Workspace 운영 복구

[English](hosted-workspace-recovery.md) | [한국어](hosted-workspace-recovery.zh-CN.md)

이 절차는 원본 호스트의 Linux durable local-process worker에서 Hosted Shell 캡처가 불완전하고 Workspace 임대가 여전히 점유된 경우에만 적용됩니다. `prepare`와 `complete` 사이에서 재시작해도 펜스가 해제되지 않으며; 운영 담당자는 모든 잠재적인 쓰기 작업이 중단되고 재시작되지 않을 것임을 확인하고, `complete`를 통해 증빙을 제출해야 합니다. 복구 후, 새로운 Session은 해당 물리적 Workspace를 사용할 수 있으며; 원본 Shell 호출은 완료되지 않으며 재시도하거나 성공 증명을 얻을 수 없습니다。

유지 명령은 `qwen-managed-agent-server-*-operator-recovery.jar`에 위치합니다. 참조 배포 산출물에서 `bin/qwen-managed-agent-operator-recovery`을 통해 호출하고; 모듈 빌드 산출물 실행 시에는 `java -jar qwen-managed-agent-server-*-operator-recovery.jar`를 사용합니다. 원본 worker 호스트에서 서비스의 OS 계정으로 실행하며, 서비스 기존 데이터베이스 설정, 전체 Runtime 자격 증명 키링 및 `QWEN_MANAGED_AGENT_RUNTIME_STATE_DIRECTORY`을 사용합니다. 이 진입점은 서버가 동일한 Spring 설정에서 active pair와 `previous-credential-keys`를 읽어옵니다. 교체 후, 시작 스크립트는 배포 산출물 루트 디렉터리에서 `config/application.yml`를 로드합니다; 파일이 다른 위치에 있으면 `SPRING_CONFIG_ADDITIONAL_LOCATION=file:<절대경로>/application.yml`을 설정합니다. 새로운 active pair와 대상 바인딩에 필요한 이전 키를 보존합니다. previous-key 매핑은 `QWEN_MANAGED_AGENT_*` 환경 변수로 제공될 수 없으며; 대괄호 키 규칙은 [교체 실행 매뉴얼](managed-agent-reference-deployment.zh-CN.md#runtime-credential-key-rotation)에서 확인하십시오. 시작 요약 및 키 사용 불가 오류는 이스케이프된 key ID만 포함하고, 절대로 secret 값을 포함하지 않습니다. 유지 프로세스는 `QWEN_MANAGED_AGENT_RUNTIME_DURABLE_LOCAL_PROCESS=true`, `QWEN_MANAGED_AGENT_RUNTIME_PROVISIONER=local-process`, `QWEN_MANAGED_AGENT_RUNTIME_OPERATOR_RECOVERY_ENABLED=true`를 설정해야 합니다. 데이터베이스와 자격 증명 환경을 보호하고, 먼저 서비스 데이터베이스 마이그레이션을 실행합니다. 이 명령은 HTTP 리스너, 스케줄러 또는 worker를 시작하지 않습니다.

1. 영향을 받은 run의 `runtime.runtimeBindingId`와 `runtime.generation`에서 매개변수를 가져옵니다. run 기록을 사용할 수 없을 경우, 권한이 부여된 DBA는 `qwen_runtime_binding` 내에서 해당 `tenant_id`, `workspace_id`의 `binding_id`, `runtime_generation` 및 `binding_state`을 읽기 전용으로 조회할 수 있습니다; 후보를 하나씩 inspect하며, 임대와 Shell 캡처가 모두 일치하는 기록만 채택합니다. 참조 번들에서 `bin/qwen-managed-agent-operator-recovery inspect <bindingId> <generation>`을 실행합니다; 모듈 빌드 산출물 실행 시에는 앞서 언급된 `java -jar` 명령을 사용합니다. 반환된 `holderKey`, Runtime Session, Shell 호출, `captureStatus` 및 `captureReason`를 기록합니다. 반드시 저장된 `producer_lost` Shell 결과와 정확하고 아직 사용 중인 Workspace 임대가 있어야 합니다. 이전 임시 worker, 등록된 신원 누락 또는 holder 누락 시에는 신원 기록을 조작하여 복구할 수 없습니다.
2. 참조 번들에서 `bin/qwen-managed-agent-operator-recovery prepare <bindingId> <generation> <holderKey> '<사고 원인>'`을 실행합니다; 모듈 빌드 산출물 실행 시에는 앞서 언급된 `java -jar` 명령을 사용합니다. 반환된 `recoveryId`을 저장합니다. 아직 끊기지 않았거나 복구가 차단된 바인딩은 `OPERATOR_RECOVERY` 펜스로 변합니다; 이미 LOST된 바인딩은 LOST 상태를 유지하고 백그라운드 복구 스캔에서 제외됩니다. Workspace 임대는 아직 해제되지 않습니다. 동일한 서비스 OS 계정 및 원인에 대한 재시도는 안전합니다; 기록된 계정, 원인, 세대 또는 holder가 다를 경우 거부됩니다. 또한 사고 기록에 실제 작업자를 기록합니다; `operator_id`는 명령을 실행한 OS 계정만 표시합니다.
3. 원본 worker를 중지하고, Workspace에 기록할 수 있는 **모든** 프로세스를 검사합니다. 여기에는 부모 프로세스에서 분리된 자식 프로세스와 외부 감시자도 포함됩니다; 원본 worker와 기록자를 재시작하지 못하도록 차단하고, 이들이 이미 중지되었음을 확인합니다. 프로세스 그룹이 종료되었거나 파이프 EOF, 시간 경과, 부모 PID 소실만으로는 정지 증명이 충분하지 않습니다. 확인할 수 없을 경우 이 단계에서 중지하고, Workspace 펜스를 유지합니다.
4. 개인 Runtime 상태 디렉터리의 직계 하위 경로에 일반 파일(심볼릭 링크가 아닌) UTF-8 JSON 파일을 생성합니다. 파일 크기는 8 KiB를 초과하지 않아야 하며, 권한은 `0600`이고, 정확히 다음 필드(예시 값 교체)를 포함합니다:

   ```json
   {
     "version": 1,
     "recoveryId": "<recoveryId>",
     "verifiedAt": "2026-09-29T03:00:00Z",
     "method": "host inspection",
     "actions": "Stopped worker and detached writers; disabled their external restart source; verified no writer remains",
     "restartPrevention": true
   }
   ```

   `verifiedAt`은 `prepare`보다 이르지 않고, 유지 호스트 현재 시간 기준 5분을 초과하지 않는 실제 UTC 확인 시간이어야 합니다. 구체적인 작업과 재시작 방지 근거를 기록합니다; 확인이 완료되기 전에는 이 선언을 쓰지 않아야 합니다. 증명서 및 사고 기록은 비밀로 유지되어야 합니다.

5. 참조 번들에서 `bin/qwen-managed-agent-operator-recovery complete <recoveryId> <absoluteEvidenceFile>`을 실행합니다; 모듈 빌드 산출물 실행 시에는 앞서 언급된 `java -jar` 명령을 사용합니다. 명령은 저장된 원본 worker의 신원을 확인합니다; 동일한 시작 시에 종료되었는지 확인하고, 원본 호스트 재부팅 후 시작 신원이 변경되었는지 확인합니다. 그 후 등록 기록을 보관하고, 덮어쓸 수 없는 선언을 영구 저장하며, 원본 holder만 회수합니다. 크래시나 일시적인 데이터베이스 실패 후에는 **동일 파일**을 사용해 재시도할 수 있습니다; 선언을 변경하면 거부됩니다. 성공 시 `completed`을 출력합니다.

완료된 후 신규 Session을 생성하고, Workspace를 사용할 수 있는지 검증합니다. 원래 라운드는 별도로 검사해야 합니다: 일부 출력 및 불확실한 부수 효과가 아직 확정되지 않았으며, Shell 호출은 재생되지 않습니다. 거부를 우회하기 위해 SQL 테이블이나 등록 파일을 수동으로 비우면 안 됩니다. 원본 등록 기록이 누락되었거나 손상되었거나, worker가 오래된 임시 모드에 속하는 경우, 이 절차는 복구를 지원하지 않습니다; 저장된 증거를 첨부해 담당자에게 상위 지원을 요청하고, 기록을 조작해서는 안 됩니다.

소프트웨어는 등록된 worker의 신원 및 정확한 SQL holder를 확인할 수 있지만, 모든 탈출 자식 프로세스가 완전히 중지되었음을 증명할 수는 없습니다. 운영 담당자의 선언이 바로 이 사실에 대한 신뢰 경계입니다.
