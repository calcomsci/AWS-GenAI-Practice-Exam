// AWS-Native Universal Sign-In & Cloud Sync Configuration
// Deployed to us-east-2 via cloud-sync/template.yaml (Cognito PKCE S256, GenerateSecret: false).
// Note: These are public SPA OAuth/API identifiers — never put OAuth client secrets here.
window.AIP_SYNC_CONFIG = {
  enabled: true,
  cognitoDomain: 'https://aip-c01-sync-calcomsci.auth.us-east-2.amazoncognito.com',
  clientId: '1aeftgbajnc18s45c3eeippav3',
  apiBaseUrl: 'https://sqbfzsirfl.execute-api.us-east-2.amazonaws.com',
  redirectUri: '', // Defaults automatically to current origin + pathname (supports both GitHub Pages & 127.0.0.1:8765)
  providers: {
    Google: true,
    SignInWithApple: false,
    Facebook: false,
    LoginWithAmazon: false,
    Microsoft: false
  }
};
