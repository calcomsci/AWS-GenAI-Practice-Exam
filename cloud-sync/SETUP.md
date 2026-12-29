# 2-Minute AWS Free-Tier Setup — 8-Character Device Sync Codes (`A7CF-9B2Z`)

This folder deploys an ultra-simple, **100% free-tier eligible** AWS backend for syncing your **300-question Mastery Bank** across devices using memorable **8-character Sync Codes** (with Email, Text/SMS, and 1-tap sync link buttons):

- **Zero OAuth apps or client secrets required** — nothing sensitive ever goes into GitHub.
- **Amazon DynamoDB (On-Demand + 15-min TTL)** — stores temporary 8-character sync codes (`32^8 = 1.1 trillion` combinations) and auto-deletes them after 15 minutes (`$0` when idle).
- **Amazon API Gateway HTTP API + AWS Lambda (Node.js 20)** — rate-limited (`10 req/s`), CORS-locked to your GitHub Pages domain, `128 KB` payload cap.

---

## Step 1: Deploy with AWS SAM (1 Command)

Make sure the [AWS CLI](https://aws.amazon.com/cli/) and [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) are installed (`aws configure`), then run:

```bash
cd cloud-sync
sam build
sam deploy --guided
```

Accept the defaults (Stack Name: `aip-c01-sync-codes`, Region: `us-east-1`, allow SAM CLI IAM role creation). When deployment completes, SAM prints one URL:

```text
ApiBaseUrl = https://xxxxxxxxxx.execute-api.us-east-1.amazonaws.com
```

---

## Step 2: Paste That Single URL into `sync-config.js`

Open `sync-config.js` in the root of `AWS-GenAI-Practice-Exam`, paste `ApiBaseUrl`, and set `enabled: true`:

```js
window.AIP_SYNC_CONFIG = {
  enabled: true,
  apiBaseUrl: 'https://xxxxxxxxxx.execute-api.us-east-1.amazonaws.com'
};
```

*(This URL is public by design—not an API key or secret. `cloud-sync/samconfig.toml` and `cloud-sync/.aws-sam/` are ignored by `.gitignore` automatically.)*

Commit and push `sync-config.js` to GitHub. Your **8-Character Sync Code**, **Email Code**, **Text Code (SMS)**, and **1-Tap Sync Link** are now live across all your devices!
