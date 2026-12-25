import {
  createHmac,
  timingSafeEqual
} from "node:crypto";

export function verifyStripeSignature(
  rawBody,
  signatureHeader,
  secret,
  now = Math.floor(Date.now() / 1000)
) {
  if (
    !Buffer.isBuffer(rawBody) ||
    typeof signatureHeader !== "string" ||
    typeof secret !== "string" ||
    !secret.startsWith("whsec_")
  ) {
    return false;
  }

  const parts = signatureHeader.split(",").map(
    part => part.trim().split("=")
  );

  const timestamps = parts
    .filter(([key]) => key === "t")
    .map(([, value]) => value);

  if (
    timestamps.length !== 1 ||
    !/^\d+$/.test(timestamps[0])
  ) {
    return false;
  }

  const timestamp = Number(timestamps[0]);

  if (
    !Number.isSafeInteger(timestamp) ||
    Math.abs(now - timestamp) > 300
  ) {
    return false;
  }

  const expected = createHmac("sha256", secret)
    .update(timestamps[0] + ".")
    .update(rawBody)
    .digest();

  const signatures = parts
    .filter(([key]) => key === "v1")
    .map(([, value]) => value);

  return signatures.some(value => {
    if (!/^[a-fA-F0-9]{64}$/.test(value || "")) {
      return false;
    }

    const received = Buffer.from(value, "hex");

    return timingSafeEqual(expected, received);
  });
}
