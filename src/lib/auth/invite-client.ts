import "server-only";

export { createPrivilegedClient as createInviteClient } from "./privileged-client";

export function inviteRedirectUrl() {
  const site = process.env.APP_ORIGIN;
  if (!site) throw new Error("Missing application origin.");
  const origin = new URL(site);
  const loopback = origin.hostname === "localhost" || origin.hostname === "127.0.0.1";
  if (origin.protocol !== "https:" && !(loopback && origin.protocol === "http:")) {
    throw new Error("The application origin must use HTTPS.");
  }
  return new URL("/auth/invite", origin.origin).href;
}
