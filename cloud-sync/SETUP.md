# AWS-Native Universal Sign-In & Cloud Sync Setup (Google, Apple, Meta, Amazon, Microsoft)

This folder deploys a **100% AWS-native, free-tier eligible** backend using **Amazon Cognito (OAuth 2.0 + PKCE)**, **API Gateway HTTP API (Cognito JWT Authorizer)**, **AWS Lambda (Node 20)**, and **Amazon DynamoDB (On-Demand)** to automatically synchronize:

- Your **300-question Mastery Bank** & **Activity Timeline**
- Your **Past Attempts History**
- Your **Active Study / Timed Exam Session in progress**

*(Users who prefer not to sign in can still use the zero-login **QR Code / 1-Tap Sync Link** tab anytime.)*

---

## Step 1: Pick Your Cognito Domain Prefix

Choose a globally unique lowercase prefix (for example: `aip-c01-sync-calcomsci`) in region `us-east-1`.

Your single **Cognito OAuth Redirect URI** (pasted into every provider console below) is:

```text
https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse
```

---

## Step 2: Register Your Identity Providers (Enable Any Subset Now — Add More Anytime)

You can enable just **1 provider** today (for example, Google) and leave the rest blank during `sam deploy`, then re-run `sam deploy` whenever you add more providers.

### 1. Google (Free — Google Cloud Console)
1. Open [Google Cloud Console — Credentials](https://console.cloud.google.com/apis/credentials).
2. Configure **OAuth consent screen** (External, scopes `openid`, `email`, `profile`).
3. Click **Create Credentials → OAuth client ID → Web application**:
   - **Authorized JavaScript origins:** `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com`
   - **Authorized redirect URIs:** `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
4. Copy **Client ID** and **Client Secret**.

### 2. Apple — Sign in with Apple (Requires Apple Developer Program)
1. Open [Apple Developer — Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/identifiers/list).
2. Register an **App ID** with **Sign in with Apple** enabled, then register a **Services ID** (e.g., `io.github.calcomsci.aipc01.signin`):
   - **Domain:** `<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com`
   - **Return URL:** `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
3. Under **Keys**, create a Sign in with Apple key, download the `.p8` private key file, and note your **Team ID**, **Key ID**, **Services ID**, and `.p8` key text.

### 3. Facebook / Meta (Free — Meta for Developers)
1. Open [Meta for Developers — My Apps](https://developers.facebook.com/apps/) → **Create App → Authenticate and request data from users with Facebook Login**.
2. Go to **Facebook Login → Settings → Valid OAuth Redirect URIs** and add:
   - `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
3. Under **App Settings → Basic**, copy **App ID** and **App Secret**.

### 4. Login with Amazon (Free — Amazon Developer Console)
1. Open [Amazon Developer Console — Login with Amazon](https://developer.amazon.com/loginwithamazon/console/site/lwa/overview.html) → **Create a New Security Profile**.
2. Open **Web Settings → Edit**:
   - **Allowed Origins:** `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com`
   - **Allowed Return URLs:** `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
3. Copy **Client ID** and **Client Secret**.

### 5. Microsoft — Personal & Work Accounts (Free — Microsoft Entra / Azure Portal)
1. Open [Microsoft Entra — App Registrations](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade) → **New registration**.
2. Under **Supported account types**, choose **Accounts in any organizational directory and personal Microsoft accounts**.
3. Under **Redirect URI → Web**, add:
   - `https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com/oauth2/idpresponse`
4. Copy **Application (client) ID**, then go to **Certificates & secrets → New client secret** and copy the **Value**.

---

## Step 3: Deploy with AWS SAM (1 Command)

Make sure [AWS CLI](https://aws.amazon.com/cli/) (`aws configure`) and [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) are installed, then run:

```bash
cd cloud-sync
sam build
sam deploy --guided
```

Enter your `CognitoDomainPrefix` and paste the credentials for whichever providers you want enabled (leave any unconfigured provider blank). All secrets are marked `NoEcho: true` in CloudFormation, and `**/samconfig.toml` + `cloud-sync/.aws-sam/` are ignored by `.gitignore` so secrets are never committed to GitHub.

SAM prints three public SPA outputs:
- `CognitoDomain`
- `CognitoClientId`
- `ApiBaseUrl`

---

## Step 4: Activate in `sync-config.js`

Open `sync-config.js` in the repository root, paste the three public outputs, flip `enabled: true`, and toggle each provider you registered to `true`:

```js
window.AIP_SYNC_CONFIG = {
  enabled: true,
  cognitoDomain: 'https://<YOUR-PREFIX>.auth.us-east-1.amazoncognito.com',
  clientId: '<CognitoClientId>',
  apiBaseUrl: 'https://<ApiId>.execute-api.us-east-1.amazonaws.com',
  redirectUri: '',
  providers: {
    Google: true,
    SignInWithApple: true,
    Facebook: true,
    LoginWithAmazon: true,
    Microsoft: true
  }
};
```

*(None of these values are secrets—the Cognito SPA client has `GenerateSecret: false` and uses OAuth 2.0 + PKCE `S256`.)*

Commit and push `sync-config.js` to GitHub. Universal Sign-In across Google, Apple, Meta, Amazon, and Microsoft is now live!
