// Public cached endpoint for admin-uploaded WebP QBank module covers in R2.
import { createFileRoute } from "@tanstack/react-router";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getCorsHeaders } from "@/lib/cors";
import { getClientIp, rateLimit, rateLimitResponse } from "@/lib/rate-limit.server";

function r2Client(): { client: S3Client; bucket: string } | null {
  const endpoint = process.env.R2_ENDPOINT;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!endpoint || !accessKeyId || !secretAccessKey) return null;
  return {
    client: new S3Client({
      region: "auto",
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    }),
    bucket: process.env.R2_BUCKET_NAME || "curaq",
  };
}

export const Route = createFileRoute("/api/public/cover")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => {
        const cors = getCorsHeaders(request, { methods: "GET, OPTIONS" });
        return new Response(null, { status: 204, headers: cors });
      },
      GET: async ({ request }) => {
        const cors = getCorsHeaders(request, { methods: "GET, OPTIONS" });
        const ip = getClientIp(request);
        const rl = rateLimit(`public-cover:${ip}`, 60_000, 240);
        if (!rl.ok) return rateLimitResponse(rl.retryAfter, cors);

        const id = new URL(request.url).searchParams.get("id") || "";
        if (!/^[a-z0-9]{16,64}$/i.test(id)) {
          return new Response("Not found", { status: 404, headers: cors });
        }

        const r2 = r2Client();
        if (!r2) {
          return new Response("Not configured", { status: 503, headers: cors });
        }

        try {
          const obj = await r2.client.send(
            new GetObjectCommand({
              Bucket: r2.bucket,
              Key: `qbank-covers/${id}.webp`,
            }),
          );
          const bytes = await obj.Body?.transformToByteArray();
          if (!bytes) {
            return new Response("Not found", { status: 404, headers: cors });
          }
          return new Response(Buffer.from(bytes), {
            status: 200,
            headers: {
              "content-type": obj.ContentType || "image/webp",
              "content-length": String(bytes.byteLength),
              "cache-control": "public, max-age=31536000, immutable",
              "x-content-type-options": "nosniff",
              ...cors,
            },
          });
        } catch {
          return new Response("Not found", { status: 404, headers: cors });
        }
      },
    },
  },
});
