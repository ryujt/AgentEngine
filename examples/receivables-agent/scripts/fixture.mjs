// 시연용 가상 자료를 바꾼다. 로직은 server/src/ledger에 있다.
import { runFixtureCommand } from "../server/src/ledger/cli.ts";

try {
  console.log(runFixtureCommand(process.argv.slice(2), process.env));
} catch (error) {
  console.error(error instanceof Error ? error.message : "자료를 바꾸지 못했습니다.");
  process.exitCode = 1;
}
