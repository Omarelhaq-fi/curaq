// Disabled endpoint: static per-bank DRM key issuance is permanently retired.
// Ephemeral per-request ECDH P-256 session keys are negotiated automatically
// per test batch inside POST /api/qbank (get_test_batch / get_answers_batch).

import { createFileRoute } from "@tanstack/react-router";
import { getCorsHeaders } from "@/lib/cors";

export const Route = createFileRoute("/api/qbank_key")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => {
        const cors = getCorsHeaders(request, { methods: "POST, OPTIONS" });
        return new Response(null, { status: 204, headers: cors });
      },
      POST: async ({ request }) => {
        const cors = getCorsHeaders(request, { methods: "POST, OPTIONS" });
        return new Response(
          JSON.stringify({
            error:
              "Static bank keys are disabled. Ephemeral session keys are negotiated per test batch.",
            code: "static_key_disabled",
          }),
          {
            status: 410,
            headers: {
              "content-type": "application/json",
              "cache-control": "no-store",
              ...cors,
            },
          },
        );
      },
    },
  },
});
