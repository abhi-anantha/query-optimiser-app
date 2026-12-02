import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

const args = process.argv.slice(2);
const index = args.indexOf("--environment-url");
const value = args[index + 1];
if (index < 0 || args.filter((arg) => arg.startsWith("--environment-url")).length !== 1 ||
    !value || !URL.canParse(value)) {
  process.stderr.write("Supply the target explicitly with --environment-url https://<environment-host>\n");
  process.exit(2);
}
const target = new URL(value);
if (target.protocol !== "https:" || target.username || target.password ||
    target.pathname !== "/" || target.search || target.hash) {
  process.stderr.write("The environment URL must be an HTTPS origin.\n");
  process.exit(2);
}
const require = createRequire(import.meta.url);
const manifest = require.resolve("dt-app/package.json");
const executable = resolve(dirname(manifest), require(manifest).bin["dt-app"]);
const result = spawnSync(process.execPath, [executable, "deploy", ...args], {
  stdio: "inherit",
  env: { ...process.env, DT_APP_ENVIRONMENT_URL: target.origin },
});
if (result.error) process.stderr.write(result.error.message + "\n");
process.exit(result.status ?? 1);
