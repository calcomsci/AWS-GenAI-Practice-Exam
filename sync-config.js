// AWS-Native Cloud Sync Configuration (Amazon Cognito + API Gateway + DynamoDB)
// Deploy cloud-sync/template.yaml with `sam deploy --guided` (see cloud-sync/SETUP.md),
// paste the three CloudFormation Outputs below, and set `enabled: true`.
window.AIP_SYNC_CONFIG = {
  enabled: false,
  cognitoDomain: '', // e.g. 'https://aip-c01-sync-xxxx.auth.us-east-1.amazoncognito.com'
  clientId: '',      // Cognito Public SPA App Client ID (Authorization Code + PKCE)
  apiBaseUrl: '',    // API Gateway HTTP API URL, e.g. 'https://abc123.execute-api.us-east-1.amazonaws.com'
  redirectUri: '',   // Optional override; defaults automatically to current origin + pathname
  providers: {
    Google: true,
    Facebook: true,
    LoginWithAmazon: true
  }
};
