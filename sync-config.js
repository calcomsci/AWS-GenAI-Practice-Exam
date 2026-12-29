// AWS Free-Tier 8-Character Sync Code Configuration (API Gateway + Lambda + DynamoDB TTL)
// Deploy cloud-sync/template.yaml with `sam deploy --guided` (see cloud-sync/SETUP.md),
// paste your ApiBaseUrl output below, and set `enabled: true`.
// Note: apiBaseUrl is a public endpoint URL — never put secrets or AWS keys here.
window.AIP_SYNC_CONFIG = {
  enabled: false,
  apiBaseUrl: '' // e.g. 'https://abc123xyz.execute-api.us-east-1.amazonaws.com'
};
