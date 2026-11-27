// Server-side per-bank question index & targeted test-batch loader.
//
// Design goals (security + 0/minimal Firestore read cost):
//   1. `loadBankIndexOnly`: returns ONLY QuestionIndexItem[] (taxonomy/filter
//      metadata; zero question text, options, images, or answers). Reads:
//        - 0 Firestore reads when in-memory cache or R2 `index.json.gz` / `chunks.json.gz` hits.
//        - 1 Firestore read when `qbanks/{id}/meta/index` single compressed doc hits.
//        - Only scans `/chunks` or `/questions` once if no cached index exists yet,
//          then writes both `meta/index` (1 doc) and R2 `index.json.gz` (when R2 is configured).
//   2. `loadTestBatchStems`: returns stems-only objects ONLY for the requested
//      `<= 40` questionIds using R2 (0 Firestore reads) or Firestore `:batchGet`
//      on those exact IDs (never scans the whole collection).

import { gzipSync, gunzipSync } from "node:zlib";
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import {
  buildQuestionIndex,
  splitQuestionsForStatic,
  type QuestionIndexItem,
} from "./qbank-drm.server";

export type BankQuestionsSnapshot = {
  index: QuestionIndexItem[];
  stemsById: Map<string, Record<string, unknown>>;
  updatedAt: number;
  exp: number;
};

type IndexCacheEntry = {
  index: QuestionIndexItem[];
  updatedAt: number;
  exp: number;
};

type FirestoreChunkDoc = {
  name?: string;
  fields?: {
    index?: { integerValue?: string };
    data?: { stringValue?: string };
  };
};

type BatchGetItem = {
  found?: {
    name?: string;
    fields?: {
      questionText?: { stringValue?: string };
      data?: { stringValue?: string };
    };
  };
};

const snapshotCache = new Map<string, BankQuestionsSnapshot>();
const indexCache = new Map<string, IndexCacheEntry>();
const SNAPSHOT_TTL_MS = 10 * 60_000;

export function invalidateBankQuestionsCache(qbankId?: string): void {
  if (qbankId) {
    snapshotCache.delete(qbankId);
    indexCache.delete(qbankId);
  } else {
    snapshotCache.clear();
    indexCache.clear();
  }
}

function getR2Client(): S3Client | null {
  if (
    !process.env.R2_ENDPOINT ||
    !process.env.R2_ACCESS_KEY_ID ||
    !process.env.R2_SECRET_ACCESS_KEY
  ) {
    return null;
  }
  return new S3Client({
    region: "auto",
    endpoint: process.env.R2_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });
}

async function readR2JsonGz(key: string): Promise<unknown | null> {
  const s3 = getR2Client();
  if (!s3) return null;
  try {
    const objRes = await s3.send(
      new GetObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME || "curaq",
        Key: key,
      }),
    );
    const bytes = await objRes.Body?.transformToByteArray();
    if (!bytes) return null;
    const rawJson = gunzipSync(bytes).toString("utf-8");
    return JSON.parse(rawJson) as unknown;
  } catch {
    return null;
  }
}

async function writeR2IndexGz(
  qbankId: string,
  index: QuestionIndexItem[],
  updatedAt: number,
): Promise<void> {
  const s3 = getR2Client();
  if (!s3) return;
  try {
    const payload = gzipSync(
      Buffer.from(JSON.stringify({ updatedAt, index }), "utf-8"),
    );
    await s3.send(
      new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME || "curaq",
        Key: `qbanks/${qbankId}/index.json.gz`,
        Body: payload,
        ContentType: "application/gzip",
      }),
    );
  } catch (e) {
    console.warn(
      "[qbank-questions] Failed to write R2 index.json.gz:",
      (e as Error).message,
    );
  }
}

async function writeFirestoreIndexDoc(
  sa: { project_id: string },
  token: string,
  qbankId: string,
  index: QuestionIndexItem[],
  updatedAt: number,
): Promise<void> {
  try {
    const gzB64 = gzipSync(
      Buffer.from(JSON.stringify(index), "utf-8"),
    ).toString("base64");
    // Firestore doc size limit is 1 MiB; guard at ~850 KB base64 (~25k+ index items).
    if (gzB64.length > 850_000) return;
    const docUrl = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/qbanks/${qbankId}/meta/index`;
    await fetch(docUrl, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          updatedAt: { integerValue: String(updatedAt || 0) },
          total: { integerValue: String(index.length) },
          indexGz: { stringValue: gzB64 },
        },
      }),
    });
  } catch (e) {
    console.warn(
      "[qbank-questions] Failed to write meta/index doc:",
      (e as Error).message,
    );
  }
}

async function readFirestoreIndexDoc(
  sa: { project_id: string },
  token: string,
  qbankId: string,
  expectedUpdatedAt: number,
): Promise<{ index: QuestionIndexItem[]; updatedAt: number } | null> {
  try {
    const docUrl = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/qbanks/${qbankId}/meta/index`;
    const res = await fetch(docUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const doc = (await res.json()) as {
      fields?: {
        updatedAt?: { integerValue?: string; doubleValue?: string };
        indexGz?: { stringValue?: string };
      };
    };
    const docUpdRaw =
      doc.fields?.updatedAt?.integerValue ||
      doc.fields?.updatedAt?.doubleValue ||
      "0";
    const docUpd = parseInt(String(docUpdRaw), 10) || 0;
    if (expectedUpdatedAt && docUpd !== expectedUpdatedAt) return null;
    const gzB64 = doc.fields?.indexGz?.stringValue;
    if (!gzB64) return null;
    const parsed = JSON.parse(
      gunzipSync(Buffer.from(gzB64, "base64")).toString("utf-8"),
    ) as unknown;
    if (!Array.isArray(parsed)) return null;
    return { index: parsed as QuestionIndexItem[], updatedAt: docUpd };
  } catch {
    return null;
  }
}

async function loadR2Snapshot(
  qbankId: string,
  expectedUpdatedAt = 0,
): Promise<BankQuestionsSnapshot | null> {
  const parsed = await readR2JsonGz(`qbanks/${qbankId}/chunks.json.gz`);
  if (!Array.isArray(parsed)) return null;
  const { stems } = splitQuestionsForStatic(parsed);
  const index = buildQuestionIndex(stems);
  const stemsById = new Map<string, Record<string, unknown>>();
  for (const s of stems) {
    if (s && s.id) stemsById.set(String(s.id), s);
  }
  const snap: BankQuestionsSnapshot = {
    index,
    stemsById,
    updatedAt: expectedUpdatedAt,
    exp: Date.now() + SNAPSHOT_TTL_MS,
  };
  snapshotCache.set(qbankId, snap);
  indexCache.set(qbankId, {
    index,
    updatedAt: expectedUpdatedAt,
    exp: snap.exp,
  });
  return snap;
}

/**
 * Loads ONLY taxonomy/filter metadata for a QBank.
 * Hot path: 0 Firestore reads (memory or R2) or 1 read (`meta/index` doc).
 */
export async function loadBankIndexOnly(
  sa: { project_id: string },
  token: string,
  qbankId: string,
  _storageProvider?: string,
  expectedUpdatedAt = 0,
): Promise<QuestionIndexItem[]> {
  const memHit = indexCache.get(qbankId);
  if (
    memHit &&
    memHit.exp > Date.now() &&
    (!expectedUpdatedAt || memHit.updatedAt === expectedUpdatedAt)
  ) {
    return memHit.index;
  }

  // 1. Try pre-built R2 index.json.gz (0 Firestore reads, tiny payload).
  const r2IdxRaw = await readR2JsonGz(`qbanks/${qbankId}/index.json.gz`);
  if (r2IdxRaw && typeof r2IdxRaw === "object" && !Array.isArray(r2IdxRaw)) {
    const obj = r2IdxRaw as { updatedAt?: unknown; index?: unknown };
    const r2Upd = Number(obj.updatedAt) || 0;
    if (
      Array.isArray(obj.index) &&
      (!expectedUpdatedAt || r2Upd === expectedUpdatedAt)
    ) {
      const idx = obj.index as QuestionIndexItem[];
      indexCache.set(qbankId, {
        index: idx,
        updatedAt: expectedUpdatedAt || r2Upd,
        exp: Date.now() + SNAPSHOT_TTL_MS,
      });
      return idx;
    }
  }

  // 2. Try R2 full chunks snapshot (0 Firestore reads) -> derive + cache index.
  const r2Snap = await loadR2Snapshot(qbankId, expectedUpdatedAt);
  if (r2Snap) {
    void writeR2IndexGz(qbankId, r2Snap.index, expectedUpdatedAt);
    return r2Snap.index;
  }

  // 3. Try single Firestore compressed index doc (1 Firestore read max).
  const fsIdx = await readFirestoreIndexDoc(
    sa,
    token,
    qbankId,
    expectedUpdatedAt,
  );
  if (fsIdx) {
    const upd = expectedUpdatedAt || fsIdx.updatedAt;
    indexCache.set(qbankId, {
      index: fsIdx.index,
      updatedAt: upd,
      exp: Date.now() + SNAPSHOT_TTL_MS,
    });
    void writeR2IndexGz(qbankId, fsIdx.index, upd);
    return fsIdx.index;
  }

  // 4. Cold first-time fallback when neither R2 nor meta/index exists yet:
  //    build once from chunks or questions (mask=data only), then persist meta/index + R2.
  const questions: unknown[] = [];
  let fetchedFromChunks = false;

  let chunkToken = "";
  const allChunks: FirestoreChunkDoc[] = [];
  while (true) {
    const params = new URLSearchParams({ pageSize: "100" });
    if (chunkToken) params.set("pageToken", chunkToken);
    const chunkUrl = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/qbanks/${qbankId}/chunks?${params}`;
    const chunkRes = await fetch(chunkUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!chunkRes.ok || chunkRes.status === 404) break;
    const chunkData = (await chunkRes.json()) as {
      documents?: FirestoreChunkDoc[];
      nextPageToken?: string;
    };
    if (chunkData.documents && chunkData.documents.length > 0) {
      fetchedFromChunks = true;
      allChunks.push(...chunkData.documents);
    }
    chunkToken = chunkData.nextPageToken || "";
    if (!chunkToken) break;
  }

  if (fetchedFromChunks) {
    allChunks.sort((a, b) => {
      const aIdx = parseInt(a.fields?.index?.integerValue || "0", 10);
      const bIdx = parseInt(b.fields?.index?.integerValue || "0", 10);
      return aIdx - bIdx;
    });
    for (const doc of allChunks) {
      const dataStr = doc.fields?.data?.stringValue;
      if (!dataStr) continue;
      try {
        let parsedChunk: unknown;
        if (dataStr.trim().startsWith("[")) {
          parsedChunk = JSON.parse(dataStr);
        } else {
          const buf = Buffer.from(dataStr, "base64");
          const rawJson = gunzipSync(buf).toString("utf-8");
          parsedChunk = JSON.parse(rawJson);
        }
        if (Array.isArray(parsedChunk)) questions.push(...parsedChunk);
      } catch (e) {
        console.error("[qbank-questions] Failed to parse chunk", doc.name, e);
      }
    }
  } else {
    let pageTokenQ = "";
    while (true) {
      const params = new URLSearchParams({
        pageSize: "300",
        "mask.fieldPaths": "data",
      });
      if (pageTokenQ) params.set("pageToken", pageTokenQ);
      const qRes = await fetch(
        `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/qbanks/${qbankId}/questions?${params}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!qRes.ok || qRes.status === 404) break;
      const qData = (await qRes.json()) as {
        documents?: Array<{
          name: string;
          fields?: { data?: { stringValue?: string } };
        }>;
        nextPageToken?: string;
      };
      if (qData && Array.isArray(qData.documents)) {
        for (const doc of qData.documents) {
          const id = doc.name.split("/").pop();
          const dataStr = doc.fields?.data?.stringValue;
          if (dataStr) {
            try {
              const parsed = JSON.parse(dataStr);
              questions.push({ id, data: parsed });
            } catch {
              /* skip corrupt doc */
            }
          }
        }
      }
      pageTokenQ = qData.nextPageToken || "";
      if (!pageTokenQ) break;
    }
  }

  const index = buildQuestionIndex(questions);
  indexCache.set(qbankId, {
    index,
    updatedAt: expectedUpdatedAt,
    exp: Date.now() + SNAPSHOT_TTL_MS,
  });

  // Persist both R2 index and single Firestore meta/index doc so future opens
  // NEVER repeat the collection scan.
  await Promise.all([
    writeFirestoreIndexDoc(sa, token, qbankId, index, expectedUpdatedAt),
    writeR2IndexGz(qbankId, index, expectedUpdatedAt),
  ]);

  return index;
}

/**
 * Publishes pre-built R2 index.json.gz + Firestore meta/index from an
 * already-loaded question list (used by admin publish/sync handlers).
 */
export async function publishBankIndexFromQuestions(
  sa: { project_id: string },
  token: string,
  qbankId: string,
  questions: unknown[],
  updatedAt: number,
): Promise<QuestionIndexItem[]> {
  const index = buildQuestionIndex(questions);
  indexCache.set(qbankId, {
    index,
    updatedAt,
    exp: Date.now() + SNAPSHOT_TTL_MS,
  });
  snapshotCache.delete(qbankId);
  await Promise.all([
    writeFirestoreIndexDoc(sa, token, qbankId, index, updatedAt),
    writeR2IndexGz(qbankId, index, updatedAt),
  ]);
  return index;
}

/**
 * Surgically updates cached index artifacts (`index.json.gz` + `meta/index`)
 * after admin add/edit/delete so the next user open never rescans `/questions`.
 */
export async function patchBankIndexAdmin(
  sa: { project_id: string },
  token: string,
  qbankId: string,
  updatedAt: number,
  changes: { upsert?: unknown[]; removeIds?: string[] },
): Promise<void> {
  try {
    let baseIndex: QuestionIndexItem[] | null = null;
    const memHit = indexCache.get(qbankId);
    if (memHit) baseIndex = memHit.index;
    if (!baseIndex) {
      const r2Raw = await readR2JsonGz(`qbanks/${qbankId}/index.json.gz`);
      if (r2Raw && typeof r2Raw === "object" && !Array.isArray(r2Raw)) {
        const obj = r2Raw as { index?: unknown };
        if (Array.isArray(obj.index))
          baseIndex = obj.index as QuestionIndexItem[];
      }
    }
    if (!baseIndex) {
      const fsIdx = await readFirestoreIndexDoc(sa, token, qbankId, 0);
      if (fsIdx) baseIndex = fsIdx.index;
    }
    if (!baseIndex) return; // Nothing cached yet; first read will build cleanly.

    const map = new Map<string, QuestionIndexItem>();
    for (const item of baseIndex) {
      if (item && item.id) map.set(item.id, item);
    }
    for (const rid of changes.removeIds || []) {
      if (rid) map.delete(rid);
    }
    if (changes.upsert && changes.upsert.length > 0) {
      for (const item of buildQuestionIndex(changes.upsert)) {
        map.set(item.id, item);
      }
    }
    const nextIndex = [...map.values()];
    indexCache.set(qbankId, {
      index: nextIndex,
      updatedAt,
      exp: Date.now() + SNAPSHOT_TTL_MS,
    });
    snapshotCache.delete(qbankId);
    await Promise.all([
      writeFirestoreIndexDoc(sa, token, qbankId, nextIndex, updatedAt),
      writeR2IndexGz(qbankId, nextIndex, updatedAt),
    ]);
  } catch (e) {
    console.warn(
      "[qbank-questions] patchBankIndexAdmin failed:",
      (e as Error).message,
    );
  }
}

/**
 * Loads stems ONLY for the requested <= 40 questionIds.
 * Uses RAM snapshot or R2 chunks (0 Firestore reads) when available; otherwise
 * fetches ONLY those <= 40 exact docs via Firestore `:batchGet`.
 */
export async function loadTestBatchStems(
  sa: { project_id: string },
  token: string,
  qbankId: string,
  requestedIds: string[],
  _storageProvider?: string,
  expectedUpdatedAt = 0,
): Promise<Record<string, unknown>[]> {
  if (!requestedIds.length) return [];

  // 1. RAM snapshot hit
  let snap = snapshotCache.get(qbankId) || null;
  if (
    snap &&
    (snap.exp <= Date.now() ||
      (expectedUpdatedAt && snap.updatedAt !== expectedUpdatedAt))
  ) {
    snap = null;
  }

  // 2. R2 snapshot (0 Firestore reads)
  if (!snap) {
    snap = await loadR2Snapshot(qbankId, expectedUpdatedAt);
  }

  if (snap) {
    const out: Record<string, unknown>[] = [];
    for (const id of requestedIds) {
      const stem = snap.stemsById.get(id);
      if (stem) out.push(stem);
    }
    return out;
  }

  // 3. Targeted Firestore :batchGet ONLY for the <= 40 requested IDs.
  //    Never loads all bank questions from Firestore.
  const docPaths = requestedIds.map(
    (id) =>
      `projects/${sa.project_id}/databases/(default)/documents/qbanks/${qbankId}/questions/${id}`,
  );
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents:batchGet`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ documents: docPaths }),
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch test batch (${res.status})`);
  }
  const items = (await res.json()) as BatchGetItem[];
  const rawDocs: unknown[] = [];
  const rawById = new Map<string, Record<string, unknown>>();
  for (const item of items || []) {
    const found = item.found;
    if (!found || !found.name) continue;
    const id = found.name.split("/").pop() || "";
    const text = found.fields?.questionText?.stringValue || "";
    const dataStr = found.fields?.data?.stringValue;
    if (!id || !dataStr) continue;
    try {
      const parsed = JSON.parse(dataStr);
      rawById.set(id, { id, text, data: parsed });
    } catch {
      /* skip malformed */
    }
  }
  for (const id of requestedIds) {
    const doc = rawById.get(id);
    if (doc) rawDocs.push(doc);
  }
  const { stems } = splitQuestionsForStatic(rawDocs);
  return stems;
}
