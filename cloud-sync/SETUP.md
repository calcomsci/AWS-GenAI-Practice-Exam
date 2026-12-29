# AWS-Native Free-Tier Cloud Sync Setup (Cognito + DynamoDB)

This folder deploys a **100% free-tier eligible** AWS backend for cross-device sign-in and progress sync:

- **Amazon Cognito** — OAuth 2.0 + PKCE sign-in with **Google**, **Facebook / Meta**, and **Login with Amazon** (free up to 10,000 monthly active users).
- **Amazon API Gateway HTTP API** — Native Cognito JWT Authorizer for permanent account sync + rate-limited `/pair` routes for **8-character temporary Sync Codes (`A7CF-9B2Z`)** with zero login required.
- **AWS Lambda (Node.js 20)** — Reads/writes only the 300-question Mastery Bank (active exam sessions stay local to each device).
- **Amazon DynamoDB (On-Demand + TTL)** — Stores per-user mastery permanently and auto-deletes temporary 8-character Sync Codes after 15 minutes (25 GB always free, \$0 when idle).

---

## Step 1: Pick Your Unique Cognito Domain Prefix

Choose a globally unique lowercase prefix, for example: `aip-c01-sync-calcomsci` in region `us-east-1`.

Your Cognito OAuth Redirect URI (which you will paste into Google, Meta, and Amazon below) will be:

```text
https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse
```

---

## Step 2: Register Your 3 Free OAuth Apps

You can register 1, 2, or all 3 providers now and add the rest anytime later.

### A. Google (Free — Google Cloud Console)
1. Open [Google Cloud Console — Credentials](https://console.cloud.google.com/apis/credentials).
2. Configure **OAuth consent screen** (External, add scopes `openid`, `email`, `profile`, publish or add test users).
3. Click **Create Credentials → OAuth client ID → Web application**.
4. Under **Authorized JavaScript origins**, add:
   - `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com`
5. Under **Authorized redirect URIs**, add:
   - `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
6. Copy the **Client ID** and **Client Secret**.

### B. Facebook / Meta (Free — Meta for Developers)
1. Open [Meta for Developers — My Apps](https://developers.facebook.com/apps/) and click **Create App → Authenticate and request data from users with Facebook Login**.
2. Go to **Facebook Login → Settings → Valid OAuth Redirect URIs** and add:
   - `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
3. Under **App Settings → Basic**, copy **App ID** and **App Secret** (and add your GitHub Pages URL under Privacy Policy / App Domains before toggling Live mode).

### C. Login with Amazon (Free — Amazon Developer Console)
1. Open [Amazon Developer Console — Login with Amazon](https://developer.amazon.com/loginwithamazon/console/site/lwa/overview.html) and click **Create a New Security Profile**.
2. Open **Web Settings → Edit**:
   - **Allowed Origins:** `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com`
   - **Allowed Return URLs:** `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
3. Copy the **Client ID** and **Client Secret**.

---

## Step 3: Deploy the AWS Backend with AWS SAM (1 Command)

Make sure the [AWS CLI](https://aws.amazon.com/cli/) and [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) are installed and configured (`aws configure`), then run:

```bash
cd cloud-sync
sam build
sam deploy --guided
```

When prompted:
- **Stack Name:** `aip-c01-cloud-sync`
- **AWS Region:** `us-east-1` (must match the region used in Step 1)
- **CognitoDomainPrefix:** `<YOUR-PREFIX>`
- Paste your **Google**, **Facebook**, and **Amazon** Client IDs & Secrets (or press Enter to leave any unconfigured provider blank for now).

When deployment finishes, AWS SAM prints three outputs:
- `CognitoDomain`
- `CognitoClientId`
- `ApiBaseUrl`

---

## Step 4: Connect Your Practice Exam Site (`sync-config.js`)

Open `sync-config.js` in the root of `AWS-GenAI-Practice-Exam`, paste those three outputs, and set `enabled: true`:

```js
window.AIP_SYNC_CONFIG = {
  enabled: true,
  cognitoDomain: 'https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com',
  clientId: '<CognitoClientId>',
  apiBaseUrl: 'https://<ApiId>.execute-api.us-east-1.amazonaws.com',
  redirectUri: '',
  providers: {
    Google: true,
    Facebook: true,
    LoginWithAmazon: true
  }
};
```

Commit and push `sync-config.js` to GitHub. Your **Sign In / Sync** buttons (Google, Facebook/Meta, and Amazon) are now live across every browser and mobile device!
