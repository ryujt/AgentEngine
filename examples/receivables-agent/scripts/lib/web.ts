// 웹 화면을 매번 빌드한다. 다른 실행기가 같은 파일을 제공하는 중에도 끊기지 않게 임시 폴더에 만든 뒤 옮긴다.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export async function buildWeb(root: string, env: Record<string, string>, onChild: (child: ChildProcess) => void): Promise<void> {
  const vite = join(root, "node_modules/vite/bin/vite.js");
  if (!existsSync(vite)) throw new Error("필요한 패키지가 없습니다. npm install을 먼저 실행하세요.");
  const temp = await mkdtemp(join(tmpdir(), "receivables-web-"));
  try {
    const child = spawn(process.execPath, [vite, "build", "web", "--outDir", temp, "--emptyOutDir", "--logLevel", "error"], {
      cwd: root, stdio: ["ignore", "ignore", "inherit"], env,
    });
    onChild(child);
    const code = await new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(1));
      child.once("exit", resolve);
    });
    if (code !== 0) throw new Error("웹 화면을 빌드하지 못했습니다.");
    await publish(temp, join(root, "web/dist"));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/** 자산을 먼저 놓고 index.html을 마지막에 바꾼다. 이전 빌드의 파일은 그 뒤에 지운다. */
export async function publish(from: string, to: string): Promise<void> {
  const list = async (dir: string) => (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((item) => item.isFile()).map((item) => join(item.parentPath, item.name).slice(dir.length + 1));
  const files = await list(from);
  files.sort((a, b) => Number(a === "index.html") - Number(b === "index.html"));
  for (const file of files) {
    const target = join(to, file);
    const [next, current] = await Promise.all([readFile(join(from, file)), readFile(target).catch(() => null)]);
    if (current?.equals(next)) continue;
    await mkdir(dirname(target), { recursive: true });
    const part = `${target}.${process.pid}.part`;
    await copyFile(join(from, file), part);
    await rename(part, target);
  }
  for (const file of await list(to)) {
    if (!files.includes(file) && !file.endsWith(".part")) await rm(join(to, file), { force: true });
  }
}
