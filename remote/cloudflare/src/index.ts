// Bring! MCP server on Cloudflare Workers, always on, behind OAuth.
//
// - /mcp                 the MCP endpoint (Streamable HTTP). Needs an OAuth access token.
// - /authorize           sign-in page claude.ai opens when someone connects. Anyone signs in
//                        with their own Bring login and gets their own lists. The owner's login
//                        (BRING_EMAIL / BRING_PASSWORD secrets) is checked against the secrets;
//                        anyone else's is checked with Bring. Optional ALLOWED_EMAILS secret
//                        (comma-separated) limits who may connect besides the owner.
//                        Passwords are never stored: a friend's grant keeps only Bring's
//                        access and refresh tokens, encrypted by workers-oauth-provider.
// - /token, /register and the /.well-known metadata are served by workers-oauth-provider,
//   which keeps clients and grants in the OAUTH_KV namespace.
//
// The tools and their behaviour are the same code as the Supabase function (protocol.ts, bring.ts).

import OAuthProvider, { OAuthError, type OAuthHelpers, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import {
  Bring,
  type BringAuth,
  BringError,
  envLogin,
  passwordLogin,
  refreshLogin,
} from "../../supabase/functions/bring-mcp/bring.ts";
import { handleRpc, timingSafeEqual } from "../../supabase/functions/bring-mcp/protocol.ts";
import { homePage, loginPage } from "./page.ts";

interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  BRING_EMAIL?: string;
  BRING_PASSWORD?: string;
  BRING_LIST?: string;
  ALLOWED_EMAILS?: string;
}

/** What a grant carries. `{}` (grants from before multi-user) means the owner. */
type Props =
  | { kind?: "owner" }
  | {
    kind: "user";
    uuid: string;
    publicUuid: string;
    tokenType: string;
    accessToken: string;
    refreshToken: string;
    expiresAt: number; // ms since epoch, when Bring's access token expires
  };
type UserProps = Extract<Props, { kind: "user" }>;

const DAY = 24 * 60 * 60 * 1000;

function userProps(auth: BringAuth, refreshToken: string): UserProps {
  return {
    kind: "user",
    uuid: auth.uuid,
    publicUuid: auth.publicUuid,
    tokenType: auth.tokenType,
    accessToken: auth.accessToken,
    refreshToken: auth.refreshToken ?? refreshToken,
    expiresAt: Date.now() + auth.expiresIn * 1000,
  };
}

const MAX_FAILURES = 10; // wrong sign-ins per IP address per hour
const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

// Bring sessions, reused while this Worker instance stays warm: the owner's, and one per friend.
let ownerBring: Bring | null = null;
let currentEnv: Env;
const userBrings = new Map<string, { bring: Bring; accessToken: string }>();

function bringFor(props: Props, env: Env): Bring {
  currentEnv = env;
  if (props.kind !== "user") {
    ownerBring ??= new Bring(
      envLogin((key) => (currentEnv as unknown as Record<string, string | undefined>)[key]),
      env.BRING_LIST,
    );
    return ownerBring;
  }
  const cached = userBrings.get(props.uuid);
  if (cached && cached.accessToken === props.accessToken) return cached.bring;

  let first = true;
  const bring = new Bring(async () => {
    // First use: the access token from the grant. If Bring rejects it, refresh once. The
    // OAuth token refresh (tokenExchangeCallback) keeps the grant's tokens current.
    if (first && props.expiresAt - Date.now() > 60_000) {
      first = false;
      return {
        accessToken: props.accessToken,
        tokenType: props.tokenType,
        expiresIn: Math.floor((props.expiresAt - Date.now()) / 1000),
        uuid: props.uuid,
        publicUuid: props.publicUuid,
      };
    }
    return await refreshLogin(props.refreshToken, props.uuid, props.publicUuid).catch((err) => {
      if (err instanceof BringError && err.message === "SIGNIN_EXPIRED") {
        throw new BringError("Your Bring sign-in has expired. Reconnect the Bring connector in claude.ai.");
      }
      throw err;
    });
  });
  userBrings.set(props.uuid, { bring, accessToken: props.accessToken });
  return bring;
}

const mcpHandler = {
  async fetch(req: Request, env: Env, ctx: ExecutionContext & { props?: Props }): Promise<Response> {
    if (req.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }
    return await handleRpc(bringFor(ctx.props ?? {}, env), req);
  },
};

/** On each OAuth token refresh, renew a friend's Bring tokens when they're within a day of expiring. */
async function tokenExchange(o: TokenExchangeCallbackOptions<Env>) {
  const props = o.props as Props;
  if (o.grantType !== "refresh_token" || props.kind !== "user") return;
  if (props.expiresAt - Date.now() > DAY) return;
  try {
    const auth = await refreshLogin(props.refreshToken, props.uuid, props.publicUuid);
    return { newProps: userProps(auth, props.refreshToken) };
  } catch (err) {
    if (err instanceof BringError && err.message === "SIGNIN_EXPIRED") {
      throw new OAuthError("invalid_grant", { description: "Your Bring sign-in expired. Connect again." });
    }
    throw err;
  }
}

function page(html: string, status = 200): Response {
  return new Response(html, { status, headers: PAGE_HEADERS });
}

const authHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/") {
      return page(homePage(url.origin + "/mcp"));
    }
    if (url.pathname !== "/authorize") return new Response("Not found", { status: 404 });

    if (!env.BRING_EMAIL || !env.BRING_PASSWORD) {
      return page(loginPage({ error: "The server isn't set up: the BRING_EMAIL and BRING_PASSWORD secrets are missing." }), 503);
    }

    // The form posts back to this same URL, so the OAuth request is in the query both times.
    let authRequest;
    try {
      authRequest = await env.OAUTH_PROVIDER.parseAuthRequest(req);
    } catch (err) {
      return page(loginPage({ error: `This sign-in link is invalid: ${(err as Error).message}` }), 400);
    }
    const client = await env.OAUTH_PROVIDER.lookupClient(authRequest.clientId);
    const clientName = client?.clientName ?? "An app";
    const redirectHost = new URL(authRequest.redirectUri).host;

    if (req.method === "GET") return page(loginPage({ clientName, redirectHost }));
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
    const failKey = `login-failures:${ip}`;
    const failures = Number(await env.OAUTH_KV.get(failKey)) || 0;
    if (failures >= MAX_FAILURES) {
      return page(loginPage({ clientName, redirectHost, error: "Too many wrong attempts. Try again in an hour." }), 429);
    }

    const form = await req.formData();
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    const password = String(form.get("password") ?? "");
    const fail = async (message: string, status = 401) => {
      await env.OAUTH_KV.put(failKey, String(failures + 1), { expirationTtl: 3600 });
      return page(loginPage({ clientName, redirectHost, error: message }), status);
    };

    let userId: string;
    let props: Props;
    if (timingSafeEqual(email, env.BRING_EMAIL.trim().toLowerCase()) && timingSafeEqual(password, env.BRING_PASSWORD)) {
      userId = "owner";
      props = { kind: "owner" };
    } else {
      const allowed = (env.ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
      if (allowed.length && !allowed.includes(email)) {
        return await fail("This Bring account isn't allowed to use this connector.", 403);
      }
      let auth: BringAuth;
      try {
        auth = await passwordLogin(email, password);
      } catch (err) {
        if (err instanceof BringError && err.message === "Wrong Bring email or password.") {
          return await fail("Wrong Bring email or password.");
        }
        console.error(err);
        return page(loginPage({ clientName, redirectHost, error: "Couldn't reach Bring. Try again in a moment." }), 502);
      }
      if (!auth.refreshToken) {
        return page(loginPage({ clientName, redirectHost, error: "Bring didn't return a sign-in token. Try again later." }), 502);
      }
      userId = encodeURIComponent(auth.uuid);
      props = userProps(auth, auth.refreshToken);
    }

    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request: authRequest,
      userId,
      metadata: { label: clientName, email },
      scope: authRequest.scope,
      props,
    });
    return Response.redirect(redirectTo, 302);
  },
};

// The resource URL must be this Worker's own address, which is only known once it's
// deployed, so the provider is built on the first request from that request's origin.
let provider: OAuthProvider<Env> | null = null;

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    provider ??= new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpHandler as never,
      defaultHandler: authHandler as never,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      resourceMetadata: { resource: new URL(req.url).origin + "/mcp", resource_name: "Bring! shopping lists" },
      accessTokenTTL: 3600,
      refreshTokenTTL: 60 * 60 * 24 * 365, // reconnect in claude.ai once a year
      tokenExchangeCallback: tokenExchange,
    });
    return provider.fetch(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
