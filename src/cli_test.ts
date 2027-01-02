import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import denoJson from "../deno.json" with { type: "json" };
import { conversionPresets } from "./calculator.ts";
import { cliVersion, runCli } from "./cli.ts";

const emptyStdin = () => Promise.resolve("");
const fixedStdin = (text: string) => () => Promise.resolve(text);
const emptyEnv = () => undefined;
const envFrom = (vars: Record<string, string>) => (name: string) => vars[name];

const withStubbedFetch = async (
  handler: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
};

Deno.test("cli --help and --version print usage and synced version", async () => {
  assertEquals(cliVersion, denoJson.version);

  const helpRes = await runCli({
    args: ["--help"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(helpRes.exitCode, 0);
  assertEquals(helpRes.stderr, "");
  assertStringIncludes(helpRes.stdout, "anomalisa check");
  assertStringIncludes(helpRes.stdout, "anomalisa send");
  assertStringIncludes(helpRes.stdout, "--conversion");
  assertStringIncludes(helpRes.stdout, "--user-spike");

  const versionRes = await runCli({
    args: ["--version"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(versionRes.exitCode, 0);
  assertEquals(versionRes.stderr, "");
  assertStringIncludes(versionRes.stdout, cliVersion);

  const shortVersionRes = await runCli({
    args: ["-v"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(shortVersionRes.exitCode, 0);
  assertStringIncludes(shortVersionRes.stdout, cliVersion);
});

Deno.test("cli check detects count normal, drop, and spike with exit codes 0 and 1", async () => {
  const normal = await runCli({
    args: ["check", "46,51,44,49,47"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(normal.exitCode, 0);
  assertEquals(normal.stderr, "");
  assertStringIncludes(normal.stdout, "NORMAL");

  const drop = await runCli({
    args: ["check", "46,51,44,49,4"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(drop.exitCode, 1);
  assertEquals(drop.stderr, "");
  assertStringIncludes(drop.stdout, "ANOMALY");
  assertStringIncludes(drop.stdout, "drop");

  const spike = await runCli({
    args: ["check", "2,4,3,2,5,3,2,4,3,2,3,4,2,3,4,2,3,24"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(spike.exitCode, 1);
  assertEquals(spike.stderr, "");
  assertStringIncludes(spike.stdout, "ANOMALY");
  assertStringIncludes(spike.stdout, "spike");
});

Deno.test("cli check reads newline/comma counts from stdin and supports --json", async () => {
  const fromStdin = await runCli({
    args: ["check", "--json"],
    stdin: fixedStdin("46\n51\n44\n49\n4\n"),
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(fromStdin.exitCode, 1);
  assertEquals(fromStdin.stderr, "");
  const parsed = JSON.parse(fromStdin.stdout);
  assertEquals(parsed.mode, "counts");
  assertEquals(parsed.anomaly, true);
  assertEquals(parsed.verdict, "drop");
  assertEquals(parsed.latest, 4);
  assert(parsed.baselineMean > 45);
  assert(parsed.poissonP < 1e-3);

  const normalJson = await runCli({
    args: ["check", "--json", "46,51,44,49,47"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(normalJson.exitCode, 0);
  const parsedNormal = JSON.parse(normalJson.stdout);
  assertEquals(parsedNormal.anomaly, false);
  assertEquals(parsedNormal.verdict, "normal");
});

Deno.test("cli check --conversion detects drop, normal, and overdispersed repeat-user false alarm", async () => {
  const shortDrop = await runCli({
    args: ["check", "--conversion"],
    stdin: fixedStdin("120,18\n115,17\n125,19\n118,3\n"),
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(shortDrop.exitCode, 1);
  assertEquals(shortDrop.stderr, "");
  assertStringIncludes(shortDrop.stdout, "ANOMALY");
  assertStringIncludes(shortDrop.stdout, "naive:");
  assertStringIncludes(shortDrop.stdout, "adjusted:");

  const normalCsv = [
    "exposures,conversions",
    "120,60",
    "118,58",
    "122,61",
    "119,59",
  ].join("\n");
  const normalRes = await runCli({
    args: ["check", "--conversion", normalCsv],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(normalRes.exitCode, 0);
  assertEquals(normalRes.stderr, "");
  assertStringIncludes(normalRes.stdout, "NORMAL");

  const stickyPreset = conversionPresets.find((p) => p.id === "sticky-repeat");
  assert(stickyPreset, "Expected sticky-repeat preset");
  const overdispersedRes = await runCli({
    args: ["check", "--conversion", "--json"],
    stdin: fixedStdin(stickyPreset.data),
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(overdispersedRes.exitCode, 0);
  assertEquals(overdispersedRes.stderr, "");
  const overdispersedJson = JSON.parse(overdispersedRes.stdout);
  assertEquals(overdispersedJson.mode, "conversion");
  assertEquals(overdispersedJson.naiveAlert, true);
  assertEquals(overdispersedJson.adjustedAlert, false);
  assertEquals(overdispersedJson.anomaly, false);
  assert(overdispersedJson.phi > 1);

  const overdispersedText = await runCli({
    args: ["check", "--conversion"],
    stdin: fixedStdin(stickyPreset.data),
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(overdispersedText.exitCode, 0);
  assertStringIncludes(overdispersedText.stdout, "NORMAL");
  assertStringIncludes(overdispersedText.stdout, "phi=");

  const brokenPreset = conversionPresets.find((p) => p.id === "broken-signup");
  assert(brokenPreset, "Expected broken-signup preset");
  const brokenRes = await runCli({
    args: [
      "check",
      "--conversion",
      "--repeat-multiplier",
      "2",
      "--recent-days",
      "3",
    ],
    stdin: fixedStdin(brokenPreset.data),
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(brokenRes.exitCode, 1);
  assertStringIncludes(brokenRes.stdout, "ANOMALY");
});

Deno.test("cli returns exit code 2 on usage and parse errors", async () => {
  const noArgs = await runCli({
    args: [],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(noArgs.exitCode, 2);
  assert(noArgs.stderr.length > 0);

  const unknownCmd = await runCli({
    args: ["wat"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(unknownCmd.exitCode, 2);
  assertStringIncludes(unknownCmd.stderr, "Unknown command");

  const emptyCheck = await runCli({
    args: ["check"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(emptyCheck.exitCode, 2);

  const badCounts = await runCli({
    args: ["check", "10,notanumber,20"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(badCounts.exitCode, 2);

  const negativeCount = await runCli({
    args: ["check", "10,-5,20"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(negativeCount.exitCode, 2);

  const badConversion = await runCli({
    args: ["check", "--conversion", "100,50"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(badConversion.exitCode, 2);

  const badConversionRow = await runCli({
    args: ["check", "--conversion"],
    stdin: fixedStdin("exposures,conversions\n100,50\nbad,row\n"),
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(badConversionRow.exitCode, 2);

  const unknownFlag = await runCli({
    args: ["check", "--bogus", "1,2,3"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(unknownFlag.exitCode, 2);

  const conflictingFlags = await runCli({
    args: ["check", "--conversion", "--user-spike", "1,2,1,2,14"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(conflictingFlags.exitCode, 2);
});

Deno.test("cli check --user-spike runs 3.5-sigma per-user spike detection with --json and exit codes 0/1/2", async () => {
  const spike = await runCli({
    args: ["check", "--user-spike", "1,2,1,2,14"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(spike.exitCode, 1);
  assertEquals(spike.stderr, "");
  assertStringIncludes(spike.stdout, "ANOMALY");
  assertStringIncludes(spike.stdout, "spike");
  assertStringIncludes(spike.stdout, "userSpike (3.5 sigma)");

  const spikeJson = await runCli({
    args: ["check", "--user-spike", "--json", "1,2,1,2,14"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(spikeJson.exitCode, 1);
  assertEquals(spikeJson.stderr, "");
  const parsed = JSON.parse(spikeJson.stdout);
  assertEquals(parsed.mode, "userSpike");
  assertEquals(parsed.anomaly, true);
  assertEquals(parsed.verdict, "spike");
  assertEquals(parsed.rule, "userSpike (3.5 sigma)");
  assertEquals(parsed.latest, 14);
  assert(parsed.zScore > 3.5);

  const normal = await runCli({
    args: ["check", "--user-spike", "1,2,1,2,2"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(normal.exitCode, 0);
  assertEquals(normal.stderr, "");
  assertStringIncludes(normal.stdout, "NORMAL");

  const lowCountGuard = await runCli({
    args: ["check", "--user-spike"],
    stdin: fixedStdin("0\n0\n0\n0\n0\n2\n"),
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(lowCountGuard.exitCode, 0);

  const lowMeanGuard4 = await runCli({
    args: ["check", "--user-spike", "0,0,1,0,0,4"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(lowMeanGuard4.exitCode, 0);

  const lowMeanGuard5 = await runCli({
    args: ["check", "--user-spike", "0,0,1,0,0,5"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(lowMeanGuard5.exitCode, 1);

  const emptyInput = await runCli({
    args: ["check", "--user-spike"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(emptyInput.exitCode, 2);

  const badInput = await runCli({
    args: ["check", "--user-spike", "1,2,nope"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(badInput.exitCode, 2);
});

Deno.test("cli send dispatches live event via SDK fetch, supports ANOMALISA_TOKEN, and validates flags", async () => {
  const requests: {
    url: string;
    body: {
      endpoint: string;
      payload: {
        token: string;
        eventName: string;
        userId?: string;
        count?: number;
      };
    };
  }[] = [];

  await withStubbedFetch(
    (input, init) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
    async () => {
      const explicit = await runCli({
        args: [
          "send",
          "--token",
          "tok-explicit",
          "--event",
          "checkout_completed",
          "--user",
          "user-123",
          "--url",
          "https://selfhosted.example.com/",
        ],
        stdin: emptyStdin,
        env: emptyEnv,
        version: cliVersion,
      });
      assertEquals(explicit.exitCode, 0);
      assertEquals(explicit.stderr, "");
      assertStringIncludes(explicit.stdout, "checkout_completed");
      assertStringIncludes(explicit.stdout, "user-123");

      const fromEnv = await runCli({
        args: ["send", "--event=signup", "--count", "3", "--json"],
        stdin: emptyStdin,
        env: envFrom({ ANOMALISA_TOKEN: "tok-from-env" }),
        version: cliVersion,
      });
      assertEquals(fromEnv.exitCode, 0);
      assertEquals(fromEnv.stderr, "");
      const parsed = JSON.parse(fromEnv.stdout);
      assertEquals(parsed.ok, true);
      assertEquals(parsed.eventName, "signup");
      assertEquals(parsed.count, 3);
    },
  );

  assertEquals(requests, [
    {
      url: "https://selfhosted.example.com",
      body: {
        endpoint: "sendEvent",
        payload: {
          token: "tok-explicit",
          eventName: "checkout_completed",
          userId: "user-123",
        },
      },
    },
    {
      url: "https://anomalisa.uriv.me",
      body: {
        endpoint: "sendEvent",
        payload: {
          token: "tok-from-env",
          eventName: "signup",
          count: 3,
        },
      },
    },
  ]);

  const missingToken = await runCli({
    args: ["send", "--event", "signup"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(missingToken.exitCode, 2);
  assertStringIncludes(missingToken.stderr, "ANOMALISA_TOKEN");

  const missingEvent = await runCli({
    args: ["send", "--token", "tok"],
    stdin: emptyStdin,
    env: emptyEnv,
    version: cliVersion,
  });
  assertEquals(missingEvent.exitCode, 2);
  assertStringIncludes(missingEvent.stderr, "--event");

  await withStubbedFetch(
    () => Promise.resolve(new Response("invalid token", { status: 401 })),
    async () => {
      const failed = await runCli({
        args: ["send", "--token", "bad", "--event", "signup"],
        stdin: emptyStdin,
        env: emptyEnv,
        version: cliVersion,
      });
      assertEquals(failed.exitCode, 1);
      assertStringIncludes(failed.stderr, "HTTP 401");
    },
  );
});
