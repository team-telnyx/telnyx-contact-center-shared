// Keep the same npm entry points in both distributions. Only a source
// checkout with the private harness installed can run these commands.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [command, ...args] = process.argv.slice(2);
const voice = ["runner", "browser-selftest", "readiness", "prepare-routing", "routing-readiness"];
const target = command === "cutover-manifest"
  ? "./generate-acd-cutover-manifest.mjs"
  : voice.includes(command) && "../tests/live-voice/" + command + ".mjs";
if (!target) throw new Error("Unknown internal command");
const script = fileURLToPath(new URL(target, import.meta.url));
if (!existsSync(script)) {
  console.error("This command requires the internal test and validation tools, which are excluded from Shared.");
  process.exitCode = 1;
} else {
  const run = spawnSync(process.execPath, [script, ...args], { stdio: "inherit" });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
}
