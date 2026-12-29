import { z } from "zod/v4";
import { captureServerEvent } from "./analytics.ts";
import { type ProjectWithOwner, withOwnedProject } from "./db.ts";
import { sendTestAnomalyAlert } from "./email.ts";

const testAnomalyBodySchema = z.object({
  token: z.string().min(1),
});

const parseJsonText = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

type TestAnomalyResult = {
  status: number;
  body: Record<string, string | boolean>;
};

const sendForProject = ({
  id,
  name,
  owner,
}: ProjectWithOwner): Promise<TestAnomalyResult> =>
  sendTestAnomalyAlert(owner.email, name, id)
    .then(() =>
      captureServerEvent(owner.email, "test_anomaly_sent", {
        projectId: id,
        projectName: name,
      })
    )
    .then(() => ({
      status: 200,
      body: { ok: true, sentTo: owner.email },
    }))
    .catch((err) => ({
      status: 500,
      body: {
        error: err instanceof Error
          ? err.message
          : "Failed to send test anomaly",
      },
    }));

export const handleTestAnomalyRequest = (
  req: Request,
  bodyText: string,
): Promise<TestAnomalyResult> =>
  withOwnedProject(
    req,
    () => {
      const parsed = testAnomalyBodySchema.safeParse(parseJsonText(bodyText));
      return parsed.success ? parsed.data : null;
    },
    (project) => sendForProject(project),
  );
