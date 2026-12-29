import crypto from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE_NAME = process.env.TABLE_NAME;
const MAX_BODY_BYTES = 128 * 1024; // 128 KB safety cap (300-question mastery is ~15-30 KB)
const PAIR_TTL_SECONDS = 15 * 60;  // 15 minutes auto-expiration

// 32 unambiguous characters (no 0/O/1/I/L) -> 32^8 = 1.099 trillion combinations
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const VALID_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    },
    body: JSON.stringify(payload)
  };
}

function generatePairCode() {
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += CODE_ALPHABET[bytes[i] & 31];
  }
  return raw;
}

function formatCode(raw) {
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

function parseMasteryBody(rawBody) {
  if (Buffer.byteLength(rawBody || '', 'utf8') > MAX_BODY_BYTES) {
    return { error: 'Mastery payload exceeds 128 KB limit.', status: 413 };
  }
  let body;
  try {
    body = JSON.parse(rawBody || '{}');
  } catch (_) {
    return { error: 'Invalid JSON body.', status: 400 };
  }
  return {
    resetAt: typeof body.resetAt === 'number' ? body.resetAt : 0,
    mastery: body.mastery && typeof body.mastery === 'object' ? body.mastery : {},
    masteryLog: Array.isArray(body.masteryLog) ? body.masteryLog.slice(0, 40) : []
  };
}

export const handler = async (event) => {
  const method = event?.requestContext?.http?.method || 'GET';
  const rawPath = event?.requestContext?.http?.path || event?.rawPath || '';

  // -------------------------------------------------------------------------
  // Public 8-Character Temporary Pairing Code Routes (No Login Required)
  // POST /pair        -> stores 300-Q mastery snapshot with 15-min TTL
  // GET  /pair/{code} -> retrieves 300-Q mastery snapshot by 8-char code
  // -------------------------------------------------------------------------
  if (rawPath === '/pair' && method === 'POST') {
    const parsed = parseMasteryBody(event.body);
    if (parsed.error) return jsonResponse(parsed.status, { error: parsed.error });

    const nowMs = Date.now();
    const expiresSec = Math.floor(nowMs / 1000) + PAIR_TTL_SECONDS;
    const rawCode = generatePairCode();

    try {
      await ddb.send(new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          userId: `PAIR#${rawCode}`,
          updatedAt: nowMs,
          resetAt: parsed.resetAt,
          mastery: parsed.mastery,
          masteryLog: parsed.masteryLog,
          ttl: expiresSec
        }
      }));
      return jsonResponse(200, {
        code: formatCode(rawCode),
        expiresAt: expiresSec * 1000
      });
    } catch (err) {
      console.error('POST /pair error:', err);
      return jsonResponse(500, { error: 'Failed to create sync code.' });
    }
  }

  if (rawPath.startsWith('/pair/') && method === 'GET') {
    const paramCode = event?.pathParameters?.code || rawPath.slice('/pair/'.length);
    const normalized = String(paramCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!VALID_CODE_RE.test(normalized)) {
      return jsonResponse(400, { error: 'Invalid 8-character sync code format.' });
    }

    try {
      const res = await ddb.send(new GetCommand({
        TableName: TABLE_NAME,
        Key: { userId: `PAIR#${normalized}` }
      }));
      const item = res.Item;
      const nowSec = Math.floor(Date.now() / 1000);
      if (!item || (item.ttl && item.ttl < nowSec)) {
        return jsonResponse(404, { error: 'Sync code not found or expired. Generate a fresh code on your other device.' });
      }
      return jsonResponse(200, {
        updatedAt: item.updatedAt || 0,
        resetAt: item.resetAt || 0,
        mastery: item.mastery || {},
        masteryLog: Array.isArray(item.masteryLog) ? item.masteryLog : []
      });
    } catch (err) {
      console.error('GET /pair/{code} error:', err);
      return jsonResponse(500, { error: 'Failed to look up sync code.' });
    }
  }

  // -------------------------------------------------------------------------
  // Authenticated Permanent Cloud Sync Routes (Cognito JWT Required)
  // GET /progress & PUT /progress -> 300-Q mastery bank only
  // -------------------------------------------------------------------------
  const claims = event?.requestContext?.authorizer?.jwt?.claims || {};
  const userId = claims.sub;
  if (!userId) {
    return jsonResponse(401, { error: 'Unauthorized: missing Cognito subject claim.' });
  }

  if (method === 'GET') {
    try {
      const res = await ddb.send(new GetCommand({
        TableName: TABLE_NAME,
        Key: { userId }
      }));
      if (!res.Item) {
        return jsonResponse(200, {
          userId,
          updatedAt: 0,
          resetAt: 0,
          mastery: {},
          masteryLog: []
        });
      }
      return jsonResponse(200, {
        userId,
        updatedAt: res.Item.updatedAt || 0,
        resetAt: res.Item.resetAt || 0,
        mastery: res.Item.mastery || {},
        masteryLog: Array.isArray(res.Item.masteryLog) ? res.Item.masteryLog : []
      });
    } catch (err) {
      console.error('GET /progress error:', err);
      return jsonResponse(500, { error: 'Failed to load synced mastery.' });
    }
  }

  if (method === 'PUT') {
    const parsed = parseMasteryBody(event.body);
    if (parsed.error) return jsonResponse(parsed.status, { error: parsed.error });

    const now = Date.now();
    try {
      await ddb.send(new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          userId,
          email: typeof claims.email === 'string' ? claims.email : undefined,
          updatedAt: now,
          resetAt: parsed.resetAt,
          mastery: parsed.mastery,
          masteryLog: parsed.masteryLog
        }
      }));
      return jsonResponse(200, { ok: true, updatedAt: now });
    } catch (err) {
      console.error('PUT /progress error:', err);
      return jsonResponse(500, { error: 'Failed to save synced mastery.' });
    }
  }

  return jsonResponse(405, { error: `Unsupported method: ${method}` });
};
