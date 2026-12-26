// 업무 서버 조립. 시계, 조사기, 사용자 자료를 밖에서 받는다.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Clock, Db, Investigator } from "./contracts.ts";
import { openDatabase } from "./db.ts";
import { createCommands } from "./http/commands.ts";
import { lockDataDir } from "./http/lock.ts";
import { stderrLog, type Log } from "./http/log.ts";
import { createQueries } from "./http/queries.ts";
import { createRouter } from "./http/router.ts";
import { createSessions } from "./http/sessions.ts";
import type { UserSource } from "./http/users.ts";
import { createLedger, type Ledger } from "./ledger/ledger.ts";
import { createReviewService, type ReviewService } from "./review/service.ts";
import { createRunService, type RunService } from "./runs/service.ts";

export interface AppOptions {
  dbPath: string;
  clock: Clock;
  investigator: Investigator;
  users: UserSource;
  /** 0이면 빈 포트를 쓴다. */
  port?: number;
  webDist?: string;
  /** 브라우저가 보는 주소. 생략하면 http://127.0.0.1:<port>다. */
  publicOrigin?: string;
  /** vite dev처럼 추가로 허용할 화면 주소. */
  devOrigin?: string;
  log?: Log;
  worker?: { attemptTimeoutMs?: number; abortGraceMs?: number; resumeWaitMs?: number };
}

export interface Login { userId: string; name: string; role: string; url: string }
export interface App {
  db: Db;
  ledger: Ledger;
  runs: RunService;
  reviews: ReviewService;
  /** 복구와 실행기를 시작하고 HTTP 포트를 연다. */
  start(): Promise<{ port: number; url: string; logins: Login[] }>;
  stop(): Promise<void>;
}

/** 폴더를 잠그고 DB를 준비한다. 다른 서버가 쓰고 있으면 ServerRunningError를 던진다. */
export function createApp(options: AppOptions): App {
  const { clock, users } = options;
  const log = options.log ?? stderrLog;
  const unlock = lockDataDir(options.dbPath);
  let db: Db;
  try {
    db = openDatabase(options.dbPath);
  } catch (error) {
    unlock();
    throw error;
  }
  const ledger = createLedger(db);
  const commands = createCommands(db, clock);
  const runs = createRunService({ db, clock, ledger, commands, investigator: options.investigator, log, ...options.worker });
  const reviews = createReviewService({ db, clock, ledger, commands, log });
  const queries = createQueries({ db, clock, ledger, userName: (id) => users.list().find((user) => user.id === id)?.name ?? id });

  let origins: string[] = [];
  const server = createServer(createRouter({
    sessions: createSessions(users), runs, reviews, queries, commands, clock, log, webDist: options.webDist,
    allowedOrigins: () => origins,
  }));
  let stopped: Promise<void> | null = null;

  return {
    db, ledger, runs, reviews,
    async start() {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.port ?? 0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      const { port } = server.address() as AddressInfo;
      const url = options.publicOrigin ?? `http://127.0.0.1:${port}`;
      origins = [url, `http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(options.devOrigin ? [options.devOrigin] : [])];
      runs.startWorker();
      const logins = users.list().map((user) => ({
        userId: user.id, name: user.name, role: user.role, url: `${url}/login?token=${encodeURIComponent(user.token)}`,
      }));
      return { port, url, logins };
    },
    stop() {
      stopped ??= (async () => {
        const closed = server.listening ? new Promise<void>((resolve) => server.close(() => resolve())) : Promise.resolve();
        await runs.stopWorker();
        server.closeAllConnections();
        await closed;
        db.close();
        unlock();
      })();
      return stopped;
    },
  };
}
