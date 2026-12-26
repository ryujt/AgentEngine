// 실행기가 갑자기 죽어도 엔진이 남지 않게 한다. 표준 입력이 닫히면 실행기가 끝난 것이다.
// 엔진이 먼저 끝나면 실행기가 이 프로세스를 끈다. 그래서 다시 쓰인 PID를 건드리지 않는다.
const pid = Number(process.argv[2]);
const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
const kill = (signal) => { try { process.kill(pid, signal); } catch { /* 이미 끝났다. */ } };

process.stdin.resume().once("close", () => {
  kill("SIGTERM");
  const deadline = Date.now() + 8000;
  const timer = setInterval(() => {
    if (alive() && Date.now() < deadline) return;
    if (alive()) kill("SIGKILL");
    clearInterval(timer);
  }, 100);
});
