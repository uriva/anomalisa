import { z } from "zod/v4";
import { captureServerEvent } from "./analytics.ts";
import {
  type AuthenticatedUser,
  type ProjectWithOwner,
  withOwnedProject,
} from "./db.ts";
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

const sendForProject = (
  { id, name }: ProjectWithOwner,
  { email }: AuthenticatedUser,
): Promise<TestAnomalyResult> =>
  sendTestAnomalyAlert(email, name, id)
    .then(() =>
      captureServerEvent(email, "test_anomaly_sent", {
        projectId: id,
        projectName: name,
      })
    )
    .then(() => ({
      status: 200,
      body: { ok: true, sentTo: email },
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
    (project, _data, user) => sendForProject(project, user),
  );
