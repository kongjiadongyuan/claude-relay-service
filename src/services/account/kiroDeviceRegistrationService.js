const fs = require('fs/promises')
const os = require('os')
const path = require('path')

function normalizeClientIdHash(clientIdHash) {
  if (typeof clientIdHash !== 'string') {
    return ''
  }

  return clientIdHash.trim()
}

function validateClientIdHash(clientIdHash) {
  const normalizedClientIdHash = normalizeClientIdHash(clientIdHash)
  if (!normalizedClientIdHash) {
    throw new Error('clientIdHash is required')
  }

  if (
    normalizedClientIdHash.includes('/') ||
    normalizedClientIdHash.includes('\\') ||
    normalizedClientIdHash.includes('..')
  ) {
    throw new Error('clientIdHash contains invalid path segments')
  }

  return normalizedClientIdHash
}

async function loadCredentialsFromClientIdHash({ clientIdHash, homeDir = os.homedir() } = {}) {
  const safeClientIdHash = validateClientIdHash(clientIdHash)
  const cacheFilePath = path.join(homeDir, '.aws', 'sso', 'cache', `${safeClientIdHash}.json`)

  const rawContent = await fs.readFile(cacheFilePath, 'utf8')
  const parsed = JSON.parse(rawContent)

  const clientId = typeof parsed?.clientId === 'string' ? parsed.clientId.trim() : ''
  const clientSecret = typeof parsed?.clientSecret === 'string' ? parsed.clientSecret.trim() : ''

  if (!clientId || !clientSecret) {
    throw new Error('SSO cache entry is missing clientId or clientSecret')
  }

  return {
    clientId,
    clientSecret
  }
}

module.exports = {
  validateClientIdHash,
  loadCredentialsFromClientIdHash
}
