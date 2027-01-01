import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE_NAME = process.env.TABLE_NAME;
const MAX_BODY_BYTES = 256 * 1024; // 256 KB safety cap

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

export const handler = async (event) => {
  const claims = event?.requestContext?.authorizer?.jwt?.claims || {};
  const userId = claims.sub;
  if (!userId) {
    return jsonResponse(401, { error: 'Unauthorized: missing Cognito subject claim.' });
  }

  const method = event?.requestContext?.http?.method || 'GET';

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
          masteryLog: [],
          history: [],
          activeSession: null,
          sessionClearedAt: 0
        });
      }
      return jsonResponse(200, {
        userId,
        updatedAt: res.Item.updatedAt || 0,
        resetAt: res.Item.resetAt || 0,
        mastery: res.Item.mastery || {},
        masteryLog: Array.isArray(res.Item.masteryLog) ? res.Item.masteryLog : [],
        history: Array.isArray(res.Item.history) ? res.Item.history : [],
        activeSession: res.Item.activeSession || null,
        sessionClearedAt: res.Item.sessionClearedAt || 0
      });
    } catch (err) {
      console.error('GET /progress error:', err);
      return jsonResponse(500, { error: 'Failed to load synced progress.' });
    }
  }

  if (method === 'PUT') {
    const rawBody = event.body || '';
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
      return jsonResponse(413, { error: 'Progress payload exceeds 256 KB limit.' });
    }

    let body;
    try {
      body = JSON.parse(rawBody || '{}');
    } catch (_) {
      return jsonResponse(400, { error: 'Invalid JSON body.' });
    }

    const now = Date.now();
    const item = {
      userId,
      email: typeof claims.email === 'string' ? claims.email : undefined,
      updatedAt: now,
      resetAt: typeof body.resetAt === 'number' ? body.resetAt : 0,
      mastery: body.mastery && typeof body.mastery === 'object' ? body.mastery : {},
      masteryLog: Array.isArray(body.masteryLog) ? body.masteryLog.slice(0, 40) : [],
      history: Array.isArray(body.history) ? body.history.slice(0, 15) : [],
      activeSession: (body.activeSession && typeof body.activeSession === 'object' && Array.isArray(body.activeSession.questionIds))
        ? body.activeSession
        : null,
      sessionClearedAt: typeof body.sessionClearedAt === 'number' ? body.sessionClearedAt : 0
    };

    try {
      await ddb.send(new PutCommand({
        TableName: TABLE_NAME,
        Item: item
      }));
      return jsonResponse(200, { ok: true, updatedAt: now });
    } catch (err) {
      console.error('PUT /progress error:', err);
      return jsonResponse(500, { error: 'Failed to save synced progress.' });
    }
  }

  return jsonResponse(405, { error: `Unsupported method: ${method}` });
};
