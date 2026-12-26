// scripts/start.mjs를 임시 폴더와 빈 포트에서 실행한다. 제품 코드는 바꾸지 않고 환경 변수만 넘긴다.
import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export type UserId = "A" | "B" | "V";
const LEDGER_TABLES = ["customers", "invoices", "payments", "bank_receipts", "evidence", "adjustments"];

export interface AppOptions {
  home: string;
  dataDir: string;
  now: string;
  portBase: number;
  engine: boolean;
  provider: Record<string, string>;
}

const free = (port: number) => new Promise<boolean>((resolve) => {
  const probe = createServer().once("error", () => resolve(false));
  probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
});

/** 방금 신호를 받은 프로세스가 사라질 시간을 1초까지 준다. */
async function gone(pid: number): Promise<boolean> {
  for (const deadline = Date.now() + 1000; Date.now() < deadline; await new Promise((resolve) => { setTimeout(resolve, 20); })) {
    try { process.kill(pid, 0); } catch { return true; }
  }
  return false;
}

export class App {
  readonly dataDir: string;
  readonly url: string;
  readonly logins: Record<UserId, string>;
  readonly ports: number[];
  readonly child: ChildProcess;
  readonly output: () => string;
  readonly pids: { server: number; engine: number | null; watcher: number | null };
  #exited: Promise<number | null>;
  #ledger: string;
  #stopped: Promise<{ code: number | null; leftovers: string[] }> | null = null;
  #env: NodeJS.ProcessEnv;

  static async start(options: AppOptions): Promise<App> {
    // 작업자마다 다른 구간에서 고른다. 다른 프로그램이 쓰는 포트는 건너뛴다.
    const ports: number[] = [];
    for (let port = options.portBase; ports.length < 3; port += 1) if (await free(port)) ports.push(port);
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: options.home, AR_DATA_DIR: options.dataDir,
      AR_PORT: String(ports[0]), AR_MCP_PORT: String(ports[1]), AR_ENGINE_PORT: String(ports[2]), ...options.provider,
    };
    const child = spawn(process.execPath, [join(ROOT, "scripts/start.mjs"), "--now", options.now, ...(options.engine ? [] : ["--no-engine"])],
      { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const exited = new Promise<number | null>((resolve) => { child.once("exit", resolve); });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill("SIGINT"); reject(new Error(`시작하지 못했습니다.\n${output}`)); }, 40_000);
      const read = (chunk: string) => {
        output += chunk;
        if (output.includes("끝내려면 Ctrl+C를 누르세요.")) { clearTimeout(timer); resolve(); }
      };
      child.stdout.setEncoding("utf8").on("data", read);
      child.stderr.setEncoding("utf8").on("data", read);
      void exited.then((code) => { clearTimeout(timer); reject(new Error(`시작 중 끝났습니다(${code}).\n${output}`)); });
    });
    return new App(options, child, exited, () => output, ports, env);
  }

  private constructor(options: AppOptions, child: ChildProcess, exited: Promise<number | null>, output: () => string, ports: number[], env: NodeJS.ProcessEnv) {
    this.dataDir = options.dataDir;
    this.child = child;
    this.output = output;
    this.ports = ports;
    this.#exited = exited;
    this.#env = env;
    this.url = /미수금 조사: (http:\S+)/.exec(output())![1]!;
    // 터미널에 나온 주소만 쓴다.
    this.logins = Object.fromEntries([...output().matchAll(/^ {2}([ABV]) \S+\((?:담당자|조회자)\) (http\S+)$/gm)].map((match) => [match[1], match[2]])) as Record<UserId, string>;
    const children = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n")
      .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((match) => match && Number(match[2]) === child.pid);
    const pid = (text: string) => { const found = children.find((match) => match![3]!.includes(text)); return found ? Number(found[1]) : null; };
    this.pids = { server: pid("server/src/main.ts")!, engine: pid("chatengine-codex"), watcher: pid("watch-engine.mjs") };
    this.#ledger = this.ledger();
  }

  /** Ctrl+C와 같은 신호로 끝낸다. 남은 프로세스와 열린 포트, 장부 변경을 돌려준다. */
  stop(): Promise<{ code: number | null; leftovers: string[] }> {
    return this.#stopped ??= this.#stop();
  }
  async #stop(): Promise<{ code: number | null; leftovers: string[] }> {
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGINT");
    const code = await this.#exited;
    const leftovers: string[] = [];
    for (const [name, pid] of Object.entries(this.pids)) {
      if (pid === null) continue;
      if (await gone(pid)) continue;
      leftovers.push(`${name} 프로세스 ${pid}`);
      process.kill(pid, "SIGKILL");
    }
    for (const port of this.ports) if (!await free(port)) leftovers.push(`포트 ${port}`);
    if (this.ledger() !== this.#ledger) leftovers.push("운영자 명령 없이 바뀐 장부");
    return { code, leftovers };
  }

  /** 업무 서버만 kill -9로 끝낸다. 실행기는 엔진도 내리고 1로 끝나야 한다. */
  async crashServer(): Promise<number | null> {
    process.kill(this.pids.server, "SIGKILL");
    return await this.#exited;
  }

  /** 운영자의 자료 변경. scripts/fixture.mjs를 별도 프로세스로 실행한다. */
  async operator(...args: string[]): Promise<string> {
    const { stdout } = await promisify(execFile)(process.execPath, [join(ROOT, "scripts/fixture.mjs"), ...args], { env: this.#env });
    this.#ledger = this.ledger();
    return stdout.trim();
  }

  rows<T = Record<string, any>>(sql: string, ...params: (string | number)[]): T[] {
    return this.#open((db) => db.prepare(sql).all(...params).map((row) => ({ ...row })) as T[]);
  }
  count(table: string, where = "1=1"): number {
    return this.rows<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)[0]!.n;
  }
  /** DB 쓰기 장애를 만들 때만 쓴다. */
  sabotage(sql: string): void { this.#open((db) => db.exec(sql)); }
  ledger(): string {
    return JSON.stringify(LEDGER_TABLES.map((table) => this.rows(`SELECT * FROM ${table} ORDER BY 1`)));
  }
  #open<T>(work: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(join(this.dataDir, "receivables.db"));
    try { db.exec("PRAGMA busy_timeout = 3000"); return work(db); } finally { db.close(); }
  }
}
