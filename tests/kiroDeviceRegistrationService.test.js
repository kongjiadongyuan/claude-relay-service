const fs = require('fs')
const fsPromises = require('fs/promises')
const os = require('os')
const path = require('path')

const {
  loadCredentialsFromClientIdHash
} = require('../src/services/account/kiroDeviceRegistrationService')

describe('kiroDeviceRegistrationService', () => {
  let tempHomeDir

  afterEach(() => {
    jest.restoreAllMocks()

    if (tempHomeDir) {
      fs.rmSync(tempHomeDir, { recursive: true, force: true })
      tempHomeDir = null
    }
  })

  test('loadCredentialsFromClientIdHash loads clientId and clientSecret from ~/.aws/sso/cache/<clientIdHash>.json', async () => {
    tempHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-sso-cache-'))
    const clientIdHash = 'abc123hash'
    const cacheDirectory = path.join(tempHomeDir, '.aws', 'sso', 'cache')
    const cacheFilePath = path.join(cacheDirectory, `${clientIdHash}.json`)

    fs.mkdirSync(cacheDirectory, { recursive: true })
    fs.writeFileSync(
      cacheFilePath,
      JSON.stringify({
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret'
      })
    )

    const readFileSpy = jest.spyOn(fsPromises, 'readFile')

    const credentials = await loadCredentialsFromClientIdHash({
      clientIdHash,
      homeDir: tempHomeDir
    })

    expect(readFileSpy).toHaveBeenCalledWith(cacheFilePath, 'utf8')
    expect(credentials).toEqual({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret'
    })
  })

  test('loadCredentialsFromClientIdHash rejects path traversal in clientIdHash', async () => {
    await expect(
      loadCredentialsFromClientIdHash({
        clientIdHash: '../escape',
        homeDir: '/tmp/home'
      })
    ).rejects.toThrow(/clientIdHash/i)

    await expect(
      loadCredentialsFromClientIdHash({
        clientIdHash: 'hash/with/slash',
        homeDir: '/tmp/home'
      })
    ).rejects.toThrow(/clientIdHash/i)

    await expect(
      loadCredentialsFromClientIdHash({
        clientIdHash: 'hash\\with\\backslash',
        homeDir: '/tmp/home'
      })
    ).rejects.toThrow(/clientIdHash/i)
  })

  test('loadCredentialsFromClientIdHash throws when cache file has malformed JSON', async () => {
    tempHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-sso-cache-'))
    const clientIdHash = 'malformedhash'
    const cacheDirectory = path.join(tempHomeDir, '.aws', 'sso', 'cache')
    const cacheFilePath = path.join(cacheDirectory, `${clientIdHash}.json`)

    fs.mkdirSync(cacheDirectory, { recursive: true })
    fs.writeFileSync(cacheFilePath, '{not-json')

    await expect(
      loadCredentialsFromClientIdHash({
        clientIdHash,
        homeDir: tempHomeDir
      })
    ).rejects.toThrow(SyntaxError)
  })

  test('loadCredentialsFromClientIdHash throws when clientId or clientSecret is missing', async () => {
    tempHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-sso-cache-'))
    const cacheDirectory = path.join(tempHomeDir, '.aws', 'sso', 'cache')

    fs.mkdirSync(cacheDirectory, { recursive: true })

    const missingSecretHash = 'missingsecret'
    fs.writeFileSync(
      path.join(cacheDirectory, `${missingSecretHash}.json`),
      JSON.stringify({
        clientId: 'test-client-id'
      })
    )

    await expect(
      loadCredentialsFromClientIdHash({
        clientIdHash: missingSecretHash,
        homeDir: tempHomeDir
      })
    ).rejects.toThrow('SSO cache entry is missing clientId or clientSecret')

    const missingClientIdHash = 'missingclientid'
    fs.writeFileSync(
      path.join(cacheDirectory, `${missingClientIdHash}.json`),
      JSON.stringify({
        clientSecret: 'test-client-secret'
      })
    )

    await expect(
      loadCredentialsFromClientIdHash({
        clientIdHash: missingClientIdHash,
        homeDir: tempHomeDir
      })
    ).rejects.toThrow('SSO cache entry is missing clientId or clientSecret')
  })
})
