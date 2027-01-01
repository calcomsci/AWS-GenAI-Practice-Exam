// AWS-Native Universal Sign-In & Cloud Sync Configuration
// Deploy cloud-sync/template.yaml with `sam deploy --guided` (see cloud-sync/SETUP.md),
// paste the three public CloudFormation outputs below, and set `enabled: true`.
// Note: These are public SPA OAuth/API identifiers (PKCE S256, GenerateSecret: false) — never put secrets here.
window.AIP_SYNC_CONFIG = {
  enabled: false,
  cognitoDomain: '', // e.g. 'https://aip-c01-sync-calcomsci.auth.us-east-1.amazoncognito.com'
  clientId: '',      // Cognito Public SPA App Client ID (no secret)
  apiBaseUrl: '',    // API Gateway HTTP API Invoke URL, e.g. 'https://abc123.execute-api.us-east-1.amazonaws.com'
  redirectUri: '',   // Optional override; defaults automatically to current origin + pathname
  providers: {
    Google: true,
    SignInWithApple: true,
    Facebook: true,
    LoginWithAmazon: true,
    Microsoft: true
  }
};
