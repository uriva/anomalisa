import { assert, assertEquals, assertFalse } from "@std/assert";
import { z } from "zod/v4";
import { apiDefinition } from "../src/api.ts";

const curlBodyPattern =
  /curl -X POST https:\/\/anomalisa\.uriv\.me[\s\S]*?-d <span class="str">'([^']+)'<\/span>/;

const sendEventRequestSchema = z.object({
  endpoint: z.literal("sendEvent"),
  payload: apiDefinition.sendEvent.input,
}).strict();

const extractCurlBody = (html: string) => {
  const match = html.match(curlBodyPattern);
  assert(match, "Expected curl example with -d JSON body in web/docs.html");
  return match[1];
};

Deno.test("web/docs.html curl example sends a valid typed-api sendEvent payload", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertFalse(html.toLowerCase().includes("jsonrpc"));
  assertFalse(html.toLowerCase().includes("json-rpc"));
  const parsed = sendEventRequestSchema.parse(
    JSON.parse(extractCurlBody(html)),
  );
  assertEquals(parsed.endpoint, "sendEvent");
  assert(parsed.payload.token.length > 0);
  assert(parsed.payload.eventName.length > 0);
});
