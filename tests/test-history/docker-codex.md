# Codex Docker 배포 검증

## CODEX-DOCKER-01 · 2026-12-09 KST

- Docker Desktop Linux/arm64, Docker 29.9.2, Compose 5.6.1. 기존 로컬 서버가 3003번을 사용하고 있어 Codex Compose에 `CHATENGINE_CODEX_HOST_PORT`를 추가하고 새 컨테이너를 `127.0.0.1:13003`에 게시했다.
- `codex/`에서 `CHATENGINE_CODEX_HOST_PORT=13003 docker compose up -d --wait --no-build` 성공. 이전 빌드 이미지 `sha256:3611149cb5cf5755d600d34839c3651977c25189700ddcdd6adfe724e1774693`로 최초 기동했다. `docker inspect`에서 `healthy`, `chatengine-codex_data`, `chatengine-codex_workspace`를 확인했다.
- `GET /api/health` 결과 `status=ok`, `implementation=codex`, `engineReady=true`. 인증 없는 `GET /api/settings`는 401, Compose bearer를 사용한 요청은 200이고 `apiKeySet=true`였다. 콘솔 출처 `http://127.0.0.1:5173`의 채팅 CORS preflight는 204와 일치하는 허용 출처를 반환했다.
- `POST /api/chat`으로 설정된 Ollama `gpt-oss:120b-cloud`를 호출해 `done.status=completed`, `done.result=DOCKER_CODEX_READY`를 확인했다. 두 번째 요청은 실제 `shell` 도구와 `is_error=false` 결과, 표준 출력 `codex-docker-tool-ok`, 같은 최종 답변을 확인했다.
- Buildx 이력 `l9lvqungue9geydomkujn2bn3`은 이전 소스 컨텍스트를 12월 8일 16:15에 읽었다. `chatengine-server/src/runtime.rs`의 마지막 변경이 16:16이어서 최신 작업 트리로 다시 빌드했다. 재배포·검증 결과는 다음 실행에 기록한다.

## CODEX-DOCKER-02 · 최신 소스로 재배포

- `codex/`에서 `CHATENGINE_CODEX_HOST_PORT=13003 docker compose build` 성공. 빌드 이력 `vdt4iovnhnioeq4vm8yfxxbwa`, 7분 14초. Buildx가 Linux/arm64 이미지를 생성했다.
- `CHATENGINE_CODEX_HOST_PORT=13003 docker compose up -d --no-build --wait` 성공. 새 컨테이너가 `healthy`에 도달했고 컨테이너의 Image ID와 방금 빌드한 이미지 ID가 `sha256:4ec6414bb5d2688bada4f9e30d37e3d94f8d5a8c88dd68c8d2774fb51bbe4a8b`로 일치했다.
- 재배포 후 13003번 포트로 `/api/health`의 `engineReady=true`, 인증된 `/api/settings` 200·마스킹, 실제 모델 `/api/chat`의 `done.status=completed`를 확인했다. 최종 응답은 이번 요청에서 생성한 임의 표식과 정확히 일치했다.
