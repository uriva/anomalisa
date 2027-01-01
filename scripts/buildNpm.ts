import { build, emptyDir } from "@deno/dnt";
import denoJson from "../deno.json" with { type: "json" };

const outDir = "./dist/npm";
await emptyDir(outDir);

const cliBinSource = (version: string): string =>
  [
    "#!/usr/bin/env node",
    'import { runCli } from "../esm/src/cli.js";',
    "",
    "const readStdin = () =>",
    "  process.stdin.isTTY",
    '    ? Promise.resolve("")',
    "    : new Promise((resolve, reject) => {",
    "      const chunks = [];",
    '      process.stdin.on("data", (chunk) => {',
    '        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);',
    "      });",
    '      process.stdin.on("end", () => {',
    '        resolve(Buffer.concat(chunks).toString("utf8"));',
    "      });",
    '      process.stdin.on("error", reject);',
    "    });",
    "",
    "const result = await runCli({",
    "  args: process.argv.slice(2),",
    "  stdin: readStdin,",
    "  env: (name) => process.env[name],",
    `  version: ${JSON.stringify(version)},`,
    "});",
    "",
    "if (result.stdout) process.stdout.write(result.stdout);",
    "if (result.stderr) process.stderr.write(result.stderr);",
    "process.exitCode = result.exitCode;",
    "",
  ].join("\n");

await build({
  entryPoints: [
    "./mod.ts",
    { name: "./cli", path: "./src/cli.ts" },
  ],
  outDir,
  importMap: "./deno.json",
  shims: {},
  scriptModule: false,
  test: false,
  typeCheck: "both",
  compilerOptions: {
    lib: ["ESNext", "DOM"],
    target: "Latest",
  },
  package: {
    name: "anomalisa",
    version: denoJson.version,
    description:
      "Zero-config statistical anomaly detection for your events. Send events, get emailed when something weird happens.",
    license: denoJson.license,
    homepage: "https://anomalisa.uriv.me",
    repository: {
      type: "git",
      url: "git+https://github.com/uriva/anomalisa.git",
    },
    bugs: {
      url: "https://github.com/uriva/anomalisa/issues",
    },
    keywords: [
      "anomaly-detection",
      "monitoring",
      "alerts",
      "observability",
      "error-tracking",
      "statistics",
      "welford",
      "events",
      "typescript",
      "cloudflare-workers",
      "nextjs",
      "hono",
      "nodejs",
      "bun",
      "deno",
      "webhooks",
      "conversion-rate",
      "zero-config",
      "poisson",
    ],
    engines: {
      node: ">=18",
    },
  },
  postBuild: () => {
    Deno.copyFileSync("README.md", `${outDir}/README.md`);
    Deno.copyFileSync("LICENSE", `${outDir}/LICENSE`);
    const binDir = `${outDir}/bin`;
    const binPath = `${binDir}/anomalisa.mjs`;
    Deno.mkdirSync(binDir, { recursive: true });
    Deno.writeTextFileSync(binPath, cliBinSource(denoJson.version));
    Deno.chmodSync(binPath, 0o755);
    const pkgPath = `${outDir}/package.json`;
    const pkg = JSON.parse(Deno.readTextFileSync(pkgPath));
    pkg.type = "module";
    pkg.types = "./esm/mod.d.ts";
    pkg.main = "./esm/mod.js";
    pkg.bin = { anomalisa: "./bin/anomalisa.mjs" };
    pkg.exports = {
      ".": {
        types: "./esm/mod.d.ts",
        import: "./esm/mod.js",
        default: "./esm/mod.js",
      },
    };
    pkg.files = ["bin/", "esm/", "README.md", "LICENSE"];
    delete pkg.dependencies;
    Deno.writeTextFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  },
});
