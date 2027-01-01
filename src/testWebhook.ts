import { z } from "zod/v4";
import {
  getProjectAlertSettings,
  type Plan,
  resolveEffectivePlan,
} from "./billing.ts";
import { type ProjectWithOwner, withOwnedProject } from "./db.ts";
import {
  buildSampleTestWebhookAnomaly,
  deliverTestWebhook,
  detectWebhookFormat,
  invalidWebhookUrlError,
  isSafeWebhookUrl,
  type TestWebhookDeliveryResult,
} from "./webhook.ts";

const testWebhookBodySchema = z.object({
  token: z.string().min(1),
  webhookUrl: z.string().optional(),
});

const parseJsonText = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const fallbackFreePlan = (): Plan => "free";

const resolveWebhookSecret = async (
  project: ProjectWithOwner,
  format: string,
): Promise<string> => {
  if (format !== "json") return "";
  const plan = await resolveEffectivePlan(
    project.owner.id,
    project.owner.email,
  ).catch(fallbackFreePlan);
  if (plan !== "pro") return "";
  const settings = await getProjectAlertSettings(project.id).catch(() => ({
    alertEmails: [],
    webhookSecret: "",
  }));
  return settings.webhookSecret.trim();
};

type TestWebhookHttpResult = {
  status: number;
  body: TestWebhookDeliveryResult | { error: string };
};

const sendForProject = async (
  project: ProjectWithOwner,
  submittedUrl?: string,
): Promise<TestWebhookHttpResult> => {
  const targetUrl = (submittedUrl?.trim() || project.webhookUrl?.trim()) ?? "";
  if (!targetUrl) {
    return {
      status: 400,
      body: {
        ok: false,
        format: "json",
        status: 0,
        error: "Enter or save a webhook URL first.",
      },
    };
  }
  const format = detectWebhookFormat(targetUrl);
  if (!isSafeWebhookUrl(targetUrl)) {
    return {
      status: 400,
      body: {
        ok: false,
        format,
        status: 0,
        error: invalidWebhookUrlError,
      },
    };
  }
  const secret = await resolveWebhookSecret(project, format);
  const result = await deliverTestWebhook(
    targetUrl,
    buildSampleTestWebhookAnomaly(project.id),
    {
      projectName: project.name,
      ...(secret ? { secret } : {}),
    },
  );
  return { status: result.ok ? 200 : 502, body: result };
};

export const handleTestWebhookRequest = (
  req: Request,
  bodyText: string,
): Promise<TestWebhookHttpResult> =>
  withOwnedProject(
    req,
    () => {
      const parsed = testWebhookBodySchema.safeParse(parseJsonText(bodyText));
      return parsed.success ? parsed.data : null;
    },
    (project, { webhookUrl }) => sendForProject(project, webhookUrl),
  );
