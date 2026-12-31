import { context } from "@uri/inject";

export const defaultPosthogKey =
  "phc_rjtFQTqewBSkcMXu7VwMPjzojSSLdxygumxwrxDcZVaU";
export const defaultPosthogHost = "https://us.i.posthog.com";

export const posthogClientScript = `<script>
    (function () {
      var ua = navigator.userAgent || "";
      var chromeMatch = ua.match(/Chrome\\/(\\d+)/);
      var isStaleChrome = Boolean(chromeMatch && Number(chromeMatch[1]) < 115);
      var isLinuxDesktop = /Linux/i.test(ua) && !/Android/i.test(ua);
      var scr = window.screen;
      var isHeadlessViewport = isLinuxDesktop && (
        (window.innerWidth === 800 && window.innerHeight === 600) ||
        Boolean(scr && scr.width === 800 && scr.height === 600)
      );
      if (
        !navigator.webdriver &&
        !isStaleChrome &&
        !isHeadlessViewport &&
        !/HeadlessChrome|bot|crawler|spider|Playwright|Puppeteer|Selenium|PhantomJS|Lighthouse/i.test(
          ua,
        )
      ) {
        !function (t, e) {
          var o, n, p, r;
          e.__SV || (window.posthog = e,
            e._i = [],
            e.init = function (i, s, a) {
              function g(t, e) {
                var o = e.split(".");
                2 == o.length && (t = t[o[0]], e = o[1]),
                  t[e] = function () {
                    t.push([e].concat(Array.prototype.slice.call(arguments, 0)));
                  };
              }
              (p = t.createElement("script")).type = "text/javascript",
                p.crossOrigin = "anonymous",
                p.async = !0,
                p.src = s.api_host.replace(".i.posthog.com", "-assets.i.posthog.com") +
                  "/static/array.js",
                (r = t.getElementsByTagName("script")[0]).parentNode.insertBefore(p, r);
              var u = e;
              for (
                void 0 !== a ? u = e[a] = [] : a = "posthog",
                  u.people = u.people || [],
                  u.toString = function (t) {
                    var e = "posthog";
                    return "posthog" !== a && (e += "." + a), t || (e += " (stub)"), e;
                  },
                  u.people.toString = function () {
                    return u.toString(1) + ".people (stub)";
                  },
                  o =
                    "init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagPayload isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug getPageViewId"
                      .split(" "),
                  n = 0;
                n < o.length;
                n++
              ) g(u, o[n]);
              e._i.push([i, s, a]);
            },
            e.__SV = 1);
        }(document, window.posthog || []);
        window.posthog.init("${defaultPosthogKey}", {
          api_host: "${defaultPosthogHost}",
          person_profiles: "identified_only",
          capture_pageview: true,
          capture_exceptions: true,
          before_send: function (event) {
            if (event && event.event === "$exception") {
              var msg = (event.properties && event.properties.$exception_message) || "";
              if (
                msg.includes("ResizeObserver") || msg.includes("Script error.") ||
                msg.includes("chrome-extension://") ||
                msg.includes("moz-extension://") ||
                msg.includes("Object Not Found Matching Id")
              ) {
                return null;
              }
            }
            return event;
          },
        });
      }
    })();
    </script>`;

export type AnalyticsProperties = Record<
  string,
  string | number | boolean | undefined
>;

const isTestRuntime = (): boolean =>
  typeof Deno !== "undefined" &&
  typeof Deno.mainModule === "string" &&
  /[._]test\.[cm]?[jt]sx?$/.test(Deno.mainModule);

const defaultAnalyticsFetch = (
  url: string,
  init?: RequestInit,
): Promise<Response> =>
  isTestRuntime()
    ? Promise.resolve(new Response(null, { status: 204 }))
    : fetch(url, init);

export const { inject: injectAnalyticsFetch, access: analyticsFetch } = context(
  defaultAnalyticsFetch,
);

const getPosthogKey = () =>
  Deno.env.get("POSTHOG_API_KEY") ??
    Deno.env.get("POSTHOG_KEY") ??
    defaultPosthogKey;
const getPosthogHost = () => Deno.env.get("POSTHOG_HOST") ?? defaultPosthogHost;

const sendServerEvent = (
  distinctId: string,
  event: string,
  properties?: AnalyticsProperties,
): Promise<void> => {
  const key = getPosthogKey();
  if (!key) return Promise.resolve();
  return analyticsFetch(`${getPosthogHost()}/capture/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: key,
      event,
      distinct_id: distinctId,
      properties: {
        $lib: "anomalisa-server",
        ...(properties ?? {}),
      },
      timestamp: new Date().toISOString(),
    }),
  }).then(() => {}).catch((err) => {
    console.warn("PostHog capture failed:", err);
  });
};

export const {
  inject: injectCaptureServerEvent,
  access: captureServerEvent,
} = context(sendServerEvent);
