async function startLoginSession({ method, mode, name, startUrl, region } = {}) {
  return {
    sessionId: `kiro_sess_${Date.now()}`,
    status: 'pending',
    method,
    mode,
    name,
    startUrl: startUrl || '',
    region: region || '',
    authUrl: mode === 'auth_code' ? 'https://example.invalid/authorize' : '',
    verificationUrl: mode === 'device_code' ? 'https://example.invalid/device' : ''
  }
}

async function getLoginSessionStatus(sessionId) {
  return {
    sessionId,
    status: 'pending'
  }
}

async function importCredentials(payload = {}) {
  return {
    accountId: 'kiro_imported_1',
    imported: true,
    method: payload.method
  }
}

module.exports = {
  startLoginSession,
  getLoginSessionStatus,
  importCredentials
}
