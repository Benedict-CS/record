/**
 * Local health check for Record: every file of `npm test` + TypeScript.
 * Unlike `npm test` it does not stop at the first failure.
 */
const { execFile } = require("child_process");
const os = require("os");
const path = require("path");

const root = path.resolve(__dirname, "..");
// package.json is the only list of tests, so this check cannot fall behind it.
const tests = require("../package.json").scripts.test.match(/src\/\S+\.test\.ts/g) ?? [];

function run(name, command) {
  return new Promise((resolve) => {
    execFile(command, { cwd: root, encoding: "utf8", shell: true }, (error, stdout, stderr) => {
      if (error) console.error(`FAIL ${name}\n${stdout}${stderr}`);
      else console.log(`OK ${name}`);
      resolve(!error);
    });
  });
}

async function main() {
  const jobs = [
    ["tsc", "npx tsc --noEmit -p ."],
    ...tests.map((file) => [file, `npx --yes tsx ${file}`]),
  ];
  let failed = tests.length === 0 ? 1 : 0;
  if (failed) console.error("FAIL no tests found in package.json");
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      if (!(await run(...job))) failed += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, os.cpus().length) }, worker));
  if (failed > 0) {
    console.error(`HEALTH_FAIL count=${failed}`);
    process.exit(1);
  }
  console.log("HEALTH_OK");
}

void main();
