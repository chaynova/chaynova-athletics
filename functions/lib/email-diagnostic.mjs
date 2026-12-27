export async function runEmailDiagnostic(env, request) {
  if (typeof request !== "function") {
    return {status: "BLOCKED", reason: "REQUEST_REQUIRED"};
  }

  if (env.EMAIL_MODE !== "LIVE" ||
      env.EMAIL_SEND_ENABLED !== "true") {
    return {status: "BLOCKED", reason: "EMAIL_DISABLED"};
  }

  if (typeof env.RESEND_API_KEY !== "string" ||
      !env.RESEND_API_KEY.startsWith("re_")) {
    return {status: "BLOCKED", reason: "INVALID_KEY_FORMAT"};
  }

  const payload = {
    from: "orders@chaynova.com",
    to: ["admin@chaynova.com"],
    reply_to: "support@chaynova.com",
    subject: "CHAYNOVA Administrator Email Diagnostic",
    text: "Controlled administrator-only email transport test."
  };

  const started = Date.now();

  try {
    const response = await request(
      "https://api.resend.com/emails",
      {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
        headers: {
          "Authorization": `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "chaynova-email-diagnostic-20261226-06D"
        },
        body: JSON.stringify(payload)
      }
    );

    const result = {
      http_status: response.status,
      elapsed_ms: Date.now() - started
    };

    if (response.status < 200 || response.status >= 300) {
      return {...result, status: "REVIEW_REQUIRED"};
    }

    const data = await response.json();

    return {
      ...result,
      status: typeof data?.id === "string" && data.id
        ? "ACCEPTED"
        : "REVIEW_REQUIRED",
      provider_id_present: Boolean(data?.id)
    };

  } catch (error) {
    return {
      status: "REVIEW_REQUIRED",
      reason: error?.name === "TimeoutError"
        ? "TIMEOUT"
        : "TRANSPORT_OR_RESPONSE_ERROR",
      elapsed_ms: Date.now() - started
    };
  }
}
