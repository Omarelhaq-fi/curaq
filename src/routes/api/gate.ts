// Dashboard Maintenance Gate endpoint.
//
// GET    /api/gate  -> { maintenance, allowed, role, message?, workerLabel? }
// POST   /api/gate  -> { code } verifies a worker access code and sets HttpOnly curaq_worker_gate cookie
// DELETE /api/gate  -> clears the curaq_worker_gate cookie

import { createFileRoute } from "@tanstack/react-router";
import { verifyFirebaseIdToken } from "@/lib/firebase.server";
import { getCorsHeaders } from "@/lib/cors";
import {
  getClientIp,
  rateLimit,
  rateLimitGlobal,
  rateLimitResponse,
} from "@/lib/rate-limit.server";
import {
  buildWorkerCookieHeader,
  checkGateAccess,
  redeemWorkerCode,
} from "@/lib/maintenance-gate.server";

function json(
  body: unknown,
  status: number,
  cors: Record<string, string>,
  extraHeaders: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...cors, ...extraHeaders },
  });
}

async function optionalUser(request: Request) {
  const auth = request.headers.get("authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  try {
    return await verifyFirebaseIdToken(m[1]);
  } catch {
    return null;
  }
}

export const Route = createFileRoute("/api/gate")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => {
        const cors = getCorsHeaders(request, {
          methods: "GET, POST, DELETE, OPTIONS",
        });
        return new Response(null, { status: 204, headers: cors });
      },

      GET: async ({ request }) => {
        const cors = getCorsHeaders(request, {
          methods: "GET, POST, DELETE, OPTIONS",
        });
        const ip = getClientIp(request);
        const rl = rateLimit(`gate:get:${ip}`, 60_000, 120);
        if (!rl.ok) return rateLimitResponse(rl.retryAfter, cors);

        const user = await optionalUser(request);
        const res = await checkGateAccess(request, user);
        return json(
          {
            maintenance: res.maintenance,
            allowed: res.allowed,
            role: res.role,
            workerLabel: res.workerLabel || null,
            message: res.maintenance ? res.settings.message : "",
          },
          200,
          cors,
        );
      },

      POST: async ({ request }) => {
        const cors = getCorsHeaders(request, {
          methods: "GET, POST, DELETE, OPTIONS",
        });
        const ip = getClientIp(request);
        const ipLimit = await rateLimitGlobal(`gate:verify:${ip}`, 300_000, 15);
        if (!ipLimit.ok) return rateLimitResponse(ipLimit.retryAfter, cors);

        let body: { action?: unknown; code?: unknown } = {};
        try {
          body = (await request.json()) as { action?: unknown; code?: unknown };
        } catch {
          return json({ error: "Bad request" }, 400, cors);
        }

        if (body.action === "lock") {
          return json({ ok: true }, 200, cors, {
            "set-cookie": buildWorkerCookieHeader("", 0, request),
          });
        }

        const user = await optionalUser(request);
        const result = await redeemWorkerCode(
          String(body.code || ""),
          request,
          user,
        );
        if (!result.ok) {
          return json({ error: result.error }, 403, cors);
        }

        return json(
          {
            ok: true,
            allowed: true,
            role: "worker",
            workerLabel: result.record.label || result.record.code,
          },
          200,
          cors,
          { "set-cookie": result.cookieHeader },
        );
      },

      DELETE: async ({ request }) => {
        const cors = getCorsHeaders(request, {
          methods: "GET, POST, DELETE, OPTIONS",
        });
        return json({ ok: true }, 200, cors, {
          "set-cookie": buildWorkerCookieHeader("", 0, request),
        });
      },
    },
  },
});
