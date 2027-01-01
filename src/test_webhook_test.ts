import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { pipe } from "gamla";
import { injectCaptureServerEvent } from "./analytics.ts";
import {
  injectGetProjectAlertSettings,
  injectGetUserSubscription,
  proFeatureRequiredError,
} from "./billing.ts";
import {
  injectProjectLookup,
  injectUpdateProjectWebhookUrl,
  injectVerifyUserToken,
  type ProjectWithOwner,
} from "./db.ts";
import { renderGuidePage } from "./guides.ts";
import { httpHandler } from "./server.ts";
import { injectTursoFetch } from "./turso.ts";
import { injectWebhookFetch } from "./webhook.ts";
import { verifyWebhookSignature } from "../mod.ts";

const owner = { id: "user-wh-1", email: "dev@example.test" };
const otherUser = { id: "user-wh-2", email: "other@example.test" };
const ownerBearer = "owner-wh-bearer";
const otherBearer = "other-wh-bearer";

const makeProject = (webhookUrl?: string): ProjectWithOwner => ({
  id: "proj-wh-1",
  name: "Checkout Service",
  token: "tok-wh-1",
  webhookUrl,
  owner,
});

const stubVerifyUser = (token: string) =>
  Promise.resolve(
    token === ownerBearer ? owner : token === otherBearer ? otherUser : null,
  );

const postJson = (path: string, body: string, bearer?: string) =>
  httpHandler(
    new Request(`https://anomalisa.uriv.me${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body,
    }),
  );

Deno.test("POST /project-settings validates https:// webhookUrl, allows empty clear, and keeps Pro gating", async () => {
  const savedUrls: Array<{ projectId: string; webhookUrl: string }> = [];
  const project = makeProject("https://hooks.example.com/old");

  await pipe(
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup((t) =>
      Promise.resolve(t === project.token ? project : null)
    ),
    injectGetUserSubscription(() => Promise.resolve(null)),
    injectUpdateProjectWebhookUrl((projectId, webhookUrl) => {
      savedUrls.push({ projectId, webhookUrl });
      return Promise.resolve();
    }),
    injectTursoFetch(() =>
      Promise.reject(new Error("Turso should not be queried"))
    ),
  )(async () => {
    const httpRes = await postJson(
      "/project-settings",
      JSON.stringify({
        token: project.token,
        action: "set",
        webhookUrl: "http://hooks.slack.com/services/T000/B000/XXX",
      }),
      ownerBearer,
    );
    assertEquals(httpRes.status, 400);
    const httpBody = await httpRes.json();
    assertStringIncludes(httpBody.error, "https://");

    const localRes = await postJson(
      "/project-settings",
      JSON.stringify({
        token: project.token,
        action: "set",
        webhookUrl: "https://127.0.0.1/hook",
      }),
      ownerBearer,
    );
    assertEquals(localRes.status, 400);

    const slackRes = await postJson(
      "/project-settings",
      JSON.stringify({
        token: project.token,
        action: "set",
        webhookUrl: "  https://hooks.slack.com/services/T000/B000/XXX  ",
      }),
      ownerBearer,
    );
    assertEquals(slackRes.status, 200);
    assertEquals(await slackRes.json(), {
      ok: true,
      webhookUrl: "https://hooks.slack.com/services/T000/B000/XXX",
      webhookFormat: "slack",
      isPro: false,
    });

    const clearRes = await postJson(
      "/project-settings",
      JSON.stringify({
        token: project.token,
        action: "set",
        webhookUrl: "   ",
      }),
      ownerBearer,
    );
    assertEquals(clearRes.status, 200);
    assertEquals(await clearRes.json(), {
      ok: true,
      webhookUrl: "",
      webhookFormat: null,
      isPro: false,
    });

    const proGateRes = await postJson(
      "/project-settings",
      JSON.stringify({
        token: project.token,
        action: "set",
        webhookUrl: "https://hooks.example.com/alerts",
        webhookSecret: "whsec_secret",
      }),
      ownerBearer,
    );
    assertEquals(proGateRes.status, 403);
    assertEquals(await proGateRes.json(), { error: proFeatureRequiredError });
  })();

  assertEquals(savedUrls, [
    {
      projectId: project.id,
      webhookUrl: "https://hooks.slack.com/services/T000/B000/XXX",
    },
    { projectId: project.id, webhookUrl: "" },
  ]);
});

Deno.test("POST /api/test-webhook enforces auth, ownership, and URL validation", async () => {
  const webhookCalls: string[] = [];
  const project = makeProject();

  await pipe(
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup((t) =>
      Promise.resolve(t === project.token ? project : null)
    ),
    injectGetUserSubscription(() => Promise.resolve(null)),
    injectWebhookFetch((url) => {
      webhookCalls.push(url);
      return Promise.resolve(new Response("ok", { status: 200 }));
    }),
  )(async () => {
    const unauth = await postJson(
      "/api/test-webhook",
      JSON.stringify({ token: project.token }),
    );
    assertEquals(unauth.status, 401);

    const other = await postJson(
      "/api/test-webhook",
      JSON.stringify({ token: project.token }),
      otherBearer,
    );
    assertEquals(other.status, 403);

    const badJson = await postJson("/api/test-webhook", "{bad", ownerBearer);
    assertEquals(badJson.status, 400);

    const noUrl = await postJson(
      "/api/test-webhook",
      JSON.stringify({ token: project.token }),
      ownerBearer,
    );
    assertEquals(noUrl.status, 400);
    const noUrlJson = await noUrl.json();
    assertEquals(noUrlJson.ok, false);
    assertEquals(noUrlJson.status, 0);

    const httpUrl = await postJson(
      "/api/test-webhook",
      JSON.stringify({
        token: project.token,
        webhookUrl: "http://hooks.slack.com/services/T/B/X",
      }),
      ownerBearer,
    );
    assertEquals(httpUrl.status, 400);
    const httpJson = await httpUrl.json();
    assertEquals(httpJson.ok, false);
    assertStringIncludes(httpJson.error, "https://");
  })();

  assertEquals(webhookCalls, []);
});

Deno.test("POST /api/test-webhook delivers Slack, Discord, and JSON payloads with Pro signing gating and zero Turso/PostHog pollution", async () => {
  const deliveries: Array<{ url: string; headers: Headers; body: string }> = [];
  const analyticsCalls: string[] = [];
  const tursoCalls: string[] = [];
  const secret = "whsec_pro_test_secret";

  const runWith = (
    project: ProjectWithOwner,
    isPro: boolean,
    fn: () => Promise<void>,
  ) =>
    pipe(
      injectVerifyUserToken(stubVerifyUser),
      injectProjectLookup((t) =>
        Promise.resolve(t === project.token ? project : null)
      ),
      injectGetUserSubscription(() =>
        Promise.resolve(
          isPro
            ? {
              userId: owner.id,
              email: owner.email,
              plan: "pro",
              status: "active",
              cancelAtPeriodEnd: false,
            }
            : null,
        )
      ),
      injectGetProjectAlertSettings(() =>
        Promise.resolve({ alertEmails: [], webhookSecret: secret })
      ),
      injectCaptureServerEvent((_id, event) => {
        analyticsCalls.push(event);
        return Promise.resolve();
      }),
      injectTursoFetch((url) => {
        tursoCalls.push(String(url));
        return Promise.reject(new Error("Turso must not be called"));
      }),
      injectWebhookFetch((url, init) => {
        deliveries.push({
          url,
          headers: new Headers(init?.headers),
          body: String(init?.body ?? ""),
        });
        const status = url.includes("discord.com")
          ? 204
          : url.includes("broken")
          ? 404
          : 200;
        return Promise.resolve(
          new Response(status === 204 ? null : "ok", { status }),
        );
      }),
    )(fn)();

  await runWith(makeProject(), false, async () => {
    const slackRes = await postJson(
      "/api/test-webhook",
      JSON.stringify({
        token: "tok-wh-1",
        webhookUrl: "https://hooks.slack.com/services/T000/B000/XXXX",
      }),
      ownerBearer,
    );
    assertEquals(slackRes.status, 200);
    assertEquals(await slackRes.json(), {
      ok: true,
      format: "slack",
      status: 200,
    });
    const slackPayload = JSON.parse(deliveries[0].body);
    assertEquals(Object.keys(slackPayload), ["text"]);
    assertStringIncludes(slackPayload.text, "Checkout Service");
    assertStringIncludes(slackPayload.text, "checkout_error");
    assertStringIncludes(slackPayload.text, "spike");
    assertStringIncludes(slackPayload.text, "48");
    assertStringIncludes(slackPayload.text, "12");
    assertStringIncludes(slackPayload.text, "https://anomalisa.uriv.me/app");
    assertEquals(deliveries[0].headers.get("x-anomalisa-signature"), null);

    const freeJsonRes = await postJson(
      "/api/test-webhook",
      JSON.stringify({
        token: "tok-wh-1",
        webhookUrl: "https://hooks.example.com/free-json",
      }),
      ownerBearer,
    );
    assertEquals(freeJsonRes.status, 200);
    assertEquals(await freeJsonRes.json(), {
      ok: true,
      format: "json",
      status: 200,
    });
    assertEquals(deliveries[1].headers.get("x-anomalisa-signature"), null);
  });

  await runWith(
    makeProject("https://discord.com/api/webhooks/123456/token-abc"),
    true,
    async () => {
      const discordRes = await postJson(
        "/api/test-webhook",
        JSON.stringify({ token: "tok-wh-1" }),
        ownerBearer,
      );
      assertEquals(discordRes.status, 200);
      assertEquals(await discordRes.json(), {
        ok: true,
        format: "discord",
        status: 204,
      });
      const discordDelivery = deliveries[2];
      const discordPayload = JSON.parse(discordDelivery.body);
      assertEquals(Object.keys(discordPayload), ["content"]);
      assertStringIncludes(discordPayload.content, "Checkout Service");
      assertStringIncludes(discordPayload.content, "checkout_error");
      assertStringIncludes(
        discordPayload.content,
        "https://anomalisa.uriv.me/app",
      );
      assertEquals(discordDelivery.headers.get("x-anomalisa-signature"), null);

      const proJsonRes = await postJson(
        "/api/test-webhook",
        JSON.stringify({
          token: "tok-wh-1",
          webhookUrl: "https://hooks.example.com/pro-json",
        }),
        ownerBearer,
      );
      assertEquals(proJsonRes.status, 200);
      assertEquals(await proJsonRes.json(), {
        ok: true,
        format: "json",
        status: 200,
      });
      const proDelivery = deliveries[3];
      const sig = proDelivery.headers.get("x-anomalisa-signature") ?? "";
      assert(sig.length > 0);
      assertEquals(
        await verifyWebhookSignature({
          payload: proDelivery.body,
          signature: sig,
          secret,
        }),
        true,
      );
      const parsedAnomaly = JSON.parse(proDelivery.body);
      assertEquals(parsedAnomaly.eventName, "checkout_error");
      assertEquals(parsedAnomaly.actual, 48);
      assertEquals(parsedAnomaly.expected, 12);

      const brokenRes = await postJson(
        "/api/test-webhook",
        JSON.stringify({
          token: "tok-wh-1",
          webhookUrl: "https://hooks.example.com/broken",
        }),
        ownerBearer,
      );
      assertEquals(brokenRes.status, 502);
      const brokenBody = await brokenRes.json();
      assertEquals(brokenBody.ok, false);
      assertEquals(brokenBody.format, "json");
      assertEquals(brokenBody.status, 404);
      assertStringIncludes(brokenBody.error, "404");
    },
  );

  assertEquals(analyticsCalls, []);
  assertEquals(tursoCalls, []);
});

Deno.test("web/app.html wires Send test webhook button, hint, and validated save while preserving Pro gate", async () => {
  const html = await Deno.readTextFile(
    new URL("../web/app.html", import.meta.url),
  );
  assertStringIncludes(html, 'id="send-test-webhook"');
  assertStringIncludes(html, "Send test webhook");
  assertStringIncludes(html, "/api/test-webhook");
  const testFetchIdx = html.indexOf('fetch("/api/test-webhook"');
  assert(testFetchIdx !== -1);
  assertStringIncludes(
    html.slice(testFetchIdx, testFetchIdx + 160),
    "headers: authHeaders()",
  );
  assertStringIncludes(html, "Slack and Discord incoming webhook URLs");
  assertStringIncludes(html, "no relay server needed");
  assertStringIncludes(html, 'id="webhook-pro-gate"');
  assertStringIncludes(html, 'id="webhook-secret-input"');
});

Deno.test("web/docs.html and Slack/Discord guide document native Slack & Discord webhooks and accurate retry behavior", async () => {
  const docsHtml = await Deno.readTextFile(
    new URL("../web/docs.html", import.meta.url),
  );
  assertStringIncludes(docsHtml, "hooks.slack.com");
  assertStringIncludes(docsHtml, "discord.com/api/webhooks/");
  assertStringIncludes(docsHtml, "no relay server");
  assertStringIncludes(docsHtml, "5xx");
  assertStringIncludes(docsHtml, "4xx");

  const guideHtml = renderGuidePage("slack-discord-pagerduty-webhook-alerts") ??
    "";
  assertStringIncludes(guideHtml, "hooks.slack.com");
  assertStringIncludes(guideHtml, "discord.com/api/webhooks/");
  assertStringIncludes(guideHtml, "no relay server");
  assertStringIncludes(guideHtml, "Send test webhook");
  assertStringIncludes(guideHtml, "4xx");
  assertEquals(guideHtml.includes("on non-2xx responses"), false);
  assertEquals(guideHtml.match(/[—–]/g), null);
});
