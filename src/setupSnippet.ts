import { context } from "@uri/inject";
import { z } from "zod/v4";
import { captureServerEvent } from "./analytics.ts";
import {
  type AuthenticatedUser,
  type ProjectWithOwner,
  withOwnedProject,
} from "./db.ts";
import { sendSetupSnippetEmail } from "./email.ts";
import { hourMs, msToBucket } from "./format.ts";
import { getTurso } from "./turso.ts";

export const maxSetupSnippetEmailsPerHour = 5;

const rateLimitProjectKey = "__setup_snippet__";
const rateLimitEventKey = "setup_snippet";

const setupSnippetBodySchema = z.object({
  token: z.string().min(1).optional(),
  projectToken: z.string().min(1).optional(),
});

const parseJsonText = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const parseSetupSnippetBody = (
  bodyText: string,
): { token: string } | null => {
  const parsed = setupSnippetBodySchema.safeParse(parseJsonText(bodyText));
  const token = parsed.success
    ? (parsed.data.token ?? parsed.data.projectToken ?? "").trim()
    : "";
  return token ? { token } : null;
};

const consumeSetupSnippetQuotaDb = async (
  userId: string,
  nowMs: number,
): Promise<boolean> => {
  const res = await getTurso().execute({
    sql:
      `INSERT INTO email_rate_limits (to_email, project_name, event_name, day_bucket, count, expires_at)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT (to_email, project_name, event_name, day_bucket)
       DO UPDATE SET count = count + 1, expires_at = excluded.expires_at
       RETURNING count;`,
    args: [
      `user:${userId}`,
      rateLimitProjectKey,
      rateLimitEventKey,
      msToBucket(nowMs),
      nowMs + hourMs,
    ],
  });
  return Number(res.rows[0]?.count ?? 0) <= maxSetupSnippetEmailsPerHour;
};

export const {
  inject: injectConsumeSetupSnippetQuota,
  access: consumeSetupSnippetQuota,
} = context(consumeSetupSnippetQuotaDb);

export type SetupSnippetResult = {
  status: number;
  body: Record<string, string | boolean>;
};

const sendSnippetForOwnedProject = (
  project: ProjectWithOwner,
  user: AuthenticatedUser,
): Promise<SetupSnippetResult> =>
  consumeSetupSnippetQuota(user.id, Date.now())
    .then((allowed): Promise<SetupSnippetResult> =>
      allowed
        ? sendSetupSnippetEmail(user.email, project.name, project.token)
          .then(() =>
            captureServerEvent(user.email, "setup_snippet_emailed", {
              projectId: project.id,
              projectName: project.name,
            })
          )
          .then(() => ({
            status: 200,
            body: { ok: true, sentTo: user.email },
          }))
        : Promise.resolve({
          status: 429,
          body: {
            error: "Too many setup snippet emails sent. Try again in an hour.",
          },
        })
    )
    .catch((err) => ({
      status: 500,
      body: {
        error: err instanceof Error
          ? err.message
          : "Failed to send setup snippet email",
      },
    }));

export const handleSetupSnippetRequest = (
  req: Request,
  bodyText: string,
): Promise<SetupSnippetResult> =>
  withOwnedProject(
    req,
    () => parseSetupSnippetBody(bodyText),
    (project, _data, user) => sendSnippetForOwnedProject(project, user),
  );
