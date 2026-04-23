const DEFAULT_MIN_INTERVAL_MS = 1000
const DEFAULT_MAX_INTERVAL_MS = 2000
const DEFAULT_JITTER_RATIO = 0.3
const HUMAN_DELAY_SHORT_MIN_MS = 50
const HUMAN_DELAY_SHORT_MAX_MS = 200
const HUMAN_DELAY_NORMAL_MIN_MS = 1000
const HUMAN_DELAY_NORMAL_MAX_MS = 3000
const HUMAN_DELAY_LONG_MIN_MS = 5000
const HUMAN_DELAY_LONG_MAX_MS = 10000
const HUMAN_DELAY_SHORT_PROBABILITY = 0.2
const HUMAN_DELAY_LONG_PROBABILITY = 0.05
const HUMAN_DELAY_RECENT_REQUEST_THRESHOLD_MS = 500

const accountStates = new Map()
let lastHumanLikeRequestAtMs = null

function setDetachedTimeout(callback, delay, ...args) {
  const handle = setTimeout(callback, delay, ...args)
  handle?.unref?.()
  return handle
}

function defaultSleep(ms) {
  return new Promise((resolve) => {
    const handle = setDetachedTimeout(resolve, ms)
    if (!handle) {
      resolve()
    }
  })
}

function normalizeAccountId(accountId) {
  return typeof accountId === 'string' ? accountId.trim() : ''
}

function resolveNow(now = Date.now) {
  if (typeof now === 'function') {
    return Number(now())
  }

  return Number(now)
}

function resolveRandomValue(random = Math.random) {
  const candidate = typeof random === 'function' ? Number(random()) : Number(random)
  if (!Number.isFinite(candidate)) {
    return Math.random()
  }

  return Math.min(1, Math.max(0, candidate))
}

function getNextLocalDayStart(nowMs) {
  const current = new Date(nowMs)
  return new Date(
    current.getFullYear(),
    current.getMonth(),
    current.getDate() + 1,
    0,
    0,
    0,
    0
  ).getTime()
}

function getOrCreateState(accountId, nowMs) {
  if (!accountStates.has(accountId)) {
    accountStates.set(accountId, {
      lastRequestAt: null,
      requestCount: 0,
      dailyRequests: 0,
      dailyResetAt: getNextLocalDayStart(nowMs)
    })
  }

  return accountStates.get(accountId)
}

function resetDailyIfNeeded(state, nowMs) {
  if (!state || !Number.isFinite(nowMs)) {
    return
  }

  if (!Number.isFinite(state.dailyResetAt) || nowMs >= state.dailyResetAt) {
    state.dailyRequests = 0
    state.dailyResetAt = getNextLocalDayStart(nowMs)
  }
}

function calculateIntervalMs({
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  maxIntervalMs = DEFAULT_MAX_INTERVAL_MS,
  jitterRatio = DEFAULT_JITTER_RATIO,
  random = Math.random
} = {}) {
  const normalizedMin = Math.max(0, Number(minIntervalMs) || 0)
  const normalizedMax = Math.max(normalizedMin, Number(maxIntervalMs) || normalizedMin)
  const randomValue = typeof random === 'function' ? Number(random()) : Math.random()
  const clampedRandom = Number.isFinite(randomValue)
    ? Math.min(1, Math.max(0, randomValue))
    : Math.random()
  const baseInterval = normalizedMin + Math.floor(clampedRandom * (normalizedMax - normalizedMin))

  const jitterRandomValue = typeof random === 'function' ? Number(random()) : Math.random()
  const clampedJitterRandom = Number.isFinite(jitterRandomValue)
    ? Math.min(1, Math.max(0, jitterRandomValue))
    : Math.random()
  const normalizedJitterRatio = Math.min(1, Math.max(0, Number(jitterRatio) || 0))
  const jitter = baseInterval * normalizedJitterRatio * (clampedJitterRandom * 2 - 1)

  return Math.max(0, Math.round(baseInterval + jitter))
}

function randomDurationMs(minMs, maxMs, random = Math.random) {
  const normalizedMin = Math.max(0, Number(minMs) || 0)
  const normalizedMax = Math.max(normalizedMin, Number(maxMs) || normalizedMin)

  if (normalizedMin >= normalizedMax) {
    return normalizedMin
  }

  return normalizedMin + Math.floor(resolveRandomValue(random) * (normalizedMax - normalizedMin))
}

function calculateHumanLikeDelay({ now = Date.now, random = Math.random } = {}) {
  const currentNow = resolveNow(now)
  const sinceLastRequestMs =
    Number.isFinite(currentNow) && Number.isFinite(lastHumanLikeRequestAtMs)
      ? currentNow - lastHumanLikeRequestAtMs
      : null

  if (Number.isFinite(currentNow)) {
    lastHumanLikeRequestAtMs = currentNow
  }

  if (
    Number.isFinite(sinceLastRequestMs) &&
    sinceLastRequestMs > 0 &&
    sinceLastRequestMs < HUMAN_DELAY_RECENT_REQUEST_THRESHOLD_MS
  ) {
    return {
      delayMs: randomDurationMs(HUMAN_DELAY_SHORT_MIN_MS, HUMAN_DELAY_SHORT_MAX_MS, random),
      bucket: 'short',
      sinceLastRequestMs
    }
  }

  const probabilityRoll = resolveRandomValue(random)

  if (probabilityRoll < HUMAN_DELAY_SHORT_PROBABILITY) {
    return {
      delayMs: randomDurationMs(HUMAN_DELAY_SHORT_MIN_MS, HUMAN_DELAY_SHORT_MAX_MS, random),
      bucket: 'short',
      sinceLastRequestMs
    }
  }

  if (probabilityRoll < HUMAN_DELAY_SHORT_PROBABILITY + HUMAN_DELAY_LONG_PROBABILITY) {
    return {
      delayMs: randomDurationMs(HUMAN_DELAY_LONG_MIN_MS, HUMAN_DELAY_LONG_MAX_MS, random),
      bucket: 'long',
      sinceLastRequestMs
    }
  }

  return {
    delayMs: randomDurationMs(HUMAN_DELAY_NORMAL_MIN_MS, HUMAN_DELAY_NORMAL_MAX_MS, random),
    bucket: 'normal',
    sinceLastRequestMs
  }
}

async function maybeApplyHumanLikeDelay({
  now = Date.now,
  sleep = defaultSleep,
  random = Math.random
} = {}) {
  const result = calculateHumanLikeDelay({ now, random })
  const delayMs = Math.max(0, Number(result?.delayMs) || 0)

  if (delayMs > 0) {
    await sleep(delayMs)
  }

  return {
    applied: delayMs > 0,
    delayMs,
    bucket: result?.bucket || null,
    sinceLastRequestMs: Number.isFinite(result?.sinceLastRequestMs)
      ? result.sinceLastRequestMs
      : null
  }
}

async function waitForTurn(
  accountId,
  {
    now = Date.now,
    sleep = defaultSleep,
    random = Math.random,
    minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
    maxIntervalMs = DEFAULT_MAX_INTERVAL_MS,
    jitterRatio = DEFAULT_JITTER_RATIO
  } = {}
) {
  const normalizedAccountId = normalizeAccountId(accountId)
  let currentNow = resolveNow(now)

  if (!normalizedAccountId || !Number.isFinite(currentNow)) {
    return {
      accountId: normalizedAccountId || null,
      waitedMs: 0,
      dailyRequests: 0,
      requestCount: 0,
      lastRequestAt: null
    }
  }

  const state = getOrCreateState(normalizedAccountId, currentNow)
  resetDailyIfNeeded(state, currentNow)

  let waitedMs = 0
  if (Number.isFinite(state.lastRequestAt)) {
    const intervalMs = calculateIntervalMs({
      minIntervalMs,
      maxIntervalMs,
      jitterRatio,
      random
    })
    const nextAllowedAt = state.lastRequestAt + intervalMs

    if (currentNow < nextAllowedAt) {
      waitedMs = nextAllowedAt - currentNow
      await sleep(waitedMs)
      currentNow = resolveNow(now)
      if (!Number.isFinite(currentNow) || currentNow < nextAllowedAt) {
        currentNow = nextAllowedAt
      }
      resetDailyIfNeeded(state, currentNow)
    }
  }

  state.lastRequestAt = currentNow
  state.requestCount += 1
  state.dailyRequests += 1

  return {
    accountId: normalizedAccountId,
    waitedMs,
    dailyRequests: state.dailyRequests,
    requestCount: state.requestCount,
    lastRequestAt: new Date(state.lastRequestAt).toISOString()
  }
}

function resetStateForTests() {
  accountStates.clear()
  lastHumanLikeRequestAtMs = null
}

module.exports = {
  DEFAULT_MIN_INTERVAL_MS,
  DEFAULT_MAX_INTERVAL_MS,
  DEFAULT_JITTER_RATIO,
  waitForTurn,
  maybeApplyHumanLikeDelay,
  resetStateForTests,
  _test: {
    calculateIntervalMs,
    calculateHumanLikeDelay,
    getNextLocalDayStart
  }
}
