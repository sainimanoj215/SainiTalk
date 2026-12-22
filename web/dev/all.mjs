// All tests: rules and clean-up at the same time (they don't touch each other), then the chat and calls in a browser (each starts by wiping).
import { spawn } from "node:child_process";
const run = (args, cwd) => new Promise((ok) => {
  let out = "";
  const c = spawn(process.execPath, ["--test", ...args], { cwd: new URL(cwd, import.meta.url) });
  c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { out += d; });
  c.on("close", (code) => { console.log(out); ok(code); });
});
const codes = await Promise.all([run(["dev/rules.test.mjs"], ".."), run(["test/cleanup.test.js"], "../../functions")]);
codes.push(await run(["dev/chat.test.mjs"], ".."));
codes.push(await run(["dev/calls.test.mjs"], ".."));
console.log(codes.some(Boolean) ? "SOME TESTS FAILED" : "ALL TESTS PASSED");
process.exit(codes.some(Boolean) ? 1 : 0);
