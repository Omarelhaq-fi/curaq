// Disabled endpoint: bulk bank downloads are permanently retired.
// Questions are delivered exclusively in ephemeral ECDH-encrypted test batches
// (max 40 questions per batch) via POST /api/qbank?action=get_test_batch.

import { createFileRoute } from "@tanstack/react-router";
import { getCorsHeaders } from "@/lib/cors";

export const Route = createFileRoute("/api/qbank_static")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => {
        const cors = getCorsHeaders(request, { methods: "GET, OPTIONS" });
        return new Response(null, { status: 204, headers: cors });
      },
      GET: async ({ request }) => {
        const cors = getCorsHeaders(request, { methods: "GET, OPTIONS" });
        return new Response(
          JSON.stringify({
            error:
              "Bulk bank download is disabled. Questions are served per encrypted test batch (max 40).",
            code: "bulk_disabled",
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
