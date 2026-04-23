jest.mock('ioredis', () => jest.fn())

jest.mock('../config/config', () => ({
  system: {
    timezoneOffset: 8
  },
  redis: {}
}))

jest.mock('../src/utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
  success: jest.fn(),
  start: jest.fn()
}))

const redis = require('../src/models/redis')

const INDEX_KEY = 'kiro:login_session:index'
const sessionKey = (sessionId) => `kiro:login_session:${sessionId}`
const lockKey = (sessionId) => `kiro:login_session:lock:${sessionId}`

function createFakeRedisClient() {
  const hashes = new Map()
  const strings = new Map()
  const sets = new Map()
  const ttls = new Map()

  function toRedisValue(value) {
    if (value === null || value === undefined) {
      return value
    }

    return String(value)
  }

  const client = {
    hset: jest.fn(async (key, values) => {
      const existing = hashes.get(key) || {}
      const next = { ...existing }

      for (const [field, value] of Object.entries(values)) {
        next[field] = toRedisValue(value)
      }

      hashes.set(key, next)
      return 1
    }),
    hgetall: jest.fn(async (key) => {
      const value = hashes.get(key)
      return value ? { ...value } : {}
    }),
    expire: jest.fn(async (key, ttlSeconds) => {
      ttls.set(key, ttlSeconds)
      return 1
    }),
    ttl: jest.fn(async (key) => {
      if (!hashes.has(key) && !strings.has(key) && !sets.has(key)) {
        return -2
      }

      return ttls.has(key) ? ttls.get(key) : -1
    }),
    del: jest.fn(async (...keys) => {
      let deleted = 0

      for (const key of keys) {
        const removed = hashes.delete(key) || strings.delete(key) || sets.delete(key)
        ttls.delete(key)
        if (removed) {
          deleted += 1
        }
      }

      return deleted
    }),
    sadd: jest.fn(async (key, ...members) => {
      const set = sets.get(key) || new Set()
      let added = 0

      for (const member of members) {
        if (!set.has(member)) {
          set.add(member)
          added += 1
        }
      }

      sets.set(key, set)
      return added
    }),
    srem: jest.fn(async (key, ...members) => {
      const set = sets.get(key)
      if (!set) {
        return 0
      }

      let removed = 0
      for (const member of members) {
        if (set.delete(member)) {
          removed += 1
        }
      }

      return removed
    }),
    smembers: jest.fn(async (key) => Array.from(sets.get(key) || [])),
    set: jest.fn(async (key, value, ...args) => {
      let nx = false
      let exSeconds = null

      for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]
        if (arg === 'NX') {
          nx = true
        }
        if (arg === 'EX') {
          exSeconds = args[index + 1]
          index += 1
        }
      }

      if (nx && strings.has(key)) {
        return null
      }

      strings.set(key, String(value))
      if (Number.isFinite(exSeconds) && exSeconds > 0) {
        ttls.set(key, exSeconds)
      }

      return 'OK'
    }),
    get: jest.fn(async (key) => (strings.has(key) ? strings.get(key) : null))
  }

  return {
    client,
    hashes,
    strings,
    sets,
    ttls
  }
}

describe('redis Kiro login-session helpers', () => {
  let originalClient
  let originalIsConnected
  let fakeRedis

  beforeEach(() => {
    originalClient = redis.client
    originalIsConnected = redis.isConnected

    fakeRedis = createFakeRedisClient()
    redis.client = fakeRedis.client
    redis.isConnected = true
  })

  afterEach(() => {
    redis.client = originalClient
    redis.isConnected = originalIsConnected
    jest.clearAllMocks()
  })

  test('persists a login session and reads it back', async () => {
    await redis.setKiroLoginSession(
      'sess_round_trip',
      {
        sessionId: 'sess_round_trip',
        status: 'pending',
        method: 'builder_id'
      },
      900
    )

    await expect(redis.getKiroLoginSession('sess_round_trip')).resolves.toEqual({
      sessionId: 'sess_round_trip',
      status: 'pending',
      method: 'builder_id'
    })
  })

  test('round-trips serialized object and array fields', async () => {
    await redis.setKiroLoginSession(
      'sess_nested',
      {
        sessionId: 'sess_nested',
        status: 'pending',
        proxy: { host: '127.0.0.1', port: 7890 },
        scopes: ['codewhisperer:completions', 'codewhisperer:analysis'],
        metadata: { region: 'us-east-1', steps: ['register', 'authorize'] }
      },
      900
    )

    await expect(redis.getKiroLoginSession('sess_nested')).resolves.toEqual({
      sessionId: 'sess_nested',
      status: 'pending',
      proxy: { host: '127.0.0.1', port: 7890 },
      scopes: ['codewhisperer:completions', 'codewhisperer:analysis'],
      metadata: { region: 'us-east-1', steps: ['register', 'authorize'] }
    })
  })

  test('returns null for a missing login session', async () => {
    await expect(redis.getKiroLoginSession('missing_session')).resolves.toBeNull()
  })

  test('adds sessions to the index and removes them on delete', async () => {
    await redis.setKiroLoginSession(
      'sess_indexed',
      { sessionId: 'sess_indexed', status: 'pending' },
      900
    )

    await expect(redis.listKiroLoginSessionIds()).resolves.toEqual(['sess_indexed'])

    await redis.deleteKiroLoginSession('sess_indexed')

    await expect(redis.listKiroLoginSessionIds()).resolves.toEqual([])
    expect(fakeRedis.sets.get(INDEX_KEY)).toEqual(new Set())
  })

  test('drops stale index members when listed sessions no longer exist', async () => {
    await redis.setKiroLoginSession('sess_live', { sessionId: 'sess_live', status: 'pending' }, 900)
    await fakeRedis.client.sadd(INDEX_KEY, 'sess_stale')

    await expect(redis.listKiroLoginSessionIds()).resolves.toEqual(['sess_live'])
    expect(fakeRedis.sets.get(INDEX_KEY)).toEqual(new Set(['sess_live']))
  })

  test('rejects a second lock acquire while the session lock is held', async () => {
    await expect(redis.acquireKiroLoginSessionLock('sess_lock', 30)).resolves.toBe(true)
    await expect(redis.acquireKiroLoginSessionLock('sess_lock', 30)).resolves.toBe(false)

    await redis.releaseKiroLoginSessionLock('sess_lock')

    await expect(redis.acquireKiroLoginSessionLock('sess_lock', 30)).resolves.toBe(true)
    expect(fakeRedis.strings.get(lockKey('sess_lock'))).toBe('1')
  })

  test('preserves the current ttl when updating an existing session without an explicit ttl override', async () => {
    await redis.setKiroLoginSession(
      'sess_ttl_keep',
      { sessionId: 'sess_ttl_keep', status: 'pending' },
      321
    )

    await expect(
      redis.updateKiroLoginSession('sess_ttl_keep', {
        status: 'completed'
      })
    ).resolves.toEqual({
      sessionId: 'sess_ttl_keep',
      status: 'completed'
    })

    expect(fakeRedis.ttls.get(sessionKey('sess_ttl_keep'))).toBe(321)
  })

  test('falls back to a 900 second ttl when redis reports no positive ttl during update', async () => {
    await redis.setKiroLoginSession(
      'sess_ttl_fallback',
      { sessionId: 'sess_ttl_fallback', status: 'pending' },
      123
    )
    fakeRedis.ttls.delete(sessionKey('sess_ttl_fallback'))

    await expect(
      redis.updateKiroLoginSession('sess_ttl_fallback', {
        status: 'completed'
      })
    ).resolves.toEqual({
      sessionId: 'sess_ttl_fallback',
      status: 'completed'
    })

    expect(fakeRedis.ttls.get(sessionKey('sess_ttl_fallback'))).toBe(900)
  })
})
