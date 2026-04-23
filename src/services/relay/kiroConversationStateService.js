const redis = require('../../models/redis')

const CONVERSATION_TTL_SECONDS = 24 * 60 * 60
const MAX_STORED_MESSAGES = 40

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value || null))
}

function extractConversationState(body = {}) {
  const messages = Array.isArray(body.messages) ? body.messages : []

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const conversationId =
      trimString(message?.additional_kwargs?.conversationId) ||
      trimString(message?.additional_kwargs?.metadata?.conversationId) ||
      trimString(message?.metadata?.conversationId)
    const continuationId =
      trimString(message?.additional_kwargs?.continuationId) ||
      trimString(message?.additional_kwargs?.metadata?.continuationId) ||
      trimString(message?.metadata?.continuationId)

    if (conversationId || continuationId) {
      return {
        conversationId,
        continuationId
      }
    }
  }

  return {
    conversationId: '',
    continuationId: ''
  }
}

function buildConversationKey(apiKeyId, conversationId) {
  return `kiro:conversation_state:${apiKeyId}:${conversationId}`
}

function shouldReplayStoredHistory(body = {}, state = {}) {
  if (!trimString(state.conversationId) || trimString(state.continuationId)) {
    return false
  }

  const messages = Array.isArray(body.messages) ? body.messages : []
  if (messages.length !== 1) {
    return false
  }

  return messages[0]?.role === 'user'
}

function trimStoredMessages(messages = []) {
  if (messages.length <= MAX_STORED_MESSAGES) {
    return messages
  }

  const startIndex = messages.length - MAX_STORED_MESSAGES
  const sliced = messages.slice(startIndex)
  return sliced[0]?.role === 'assistant' ? sliced.slice(1) : sliced
}

function buildAssistantMessage(blocks = []) {
  const content = Array.isArray(blocks)
    ? blocks.filter((block) => block && typeof block === 'object' && !Array.isArray(block))
    : []

  if (content.length === 0) {
    return null
  }

  return {
    role: 'assistant',
    content: cloneJson(content)
  }
}

async function loadConversationRecord(apiKeyId, conversationId) {
  if (!trimString(apiKeyId) || !trimString(conversationId)) {
    return null
  }

  const client = typeof redis.getClientSafe === 'function' ? redis.getClientSafe() : null
  if (!client || typeof client.get !== 'function') {
    return null
  }

  const raw = await client.get(buildConversationKey(apiKeyId, conversationId))
  if (!raw) {
    return null
  }

  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.messages)) {
      return parsed
    }
  } catch {
    return null
  }

  return null
}

async function persistConversationRecord(apiKeyId, conversationId, record) {
  if (!trimString(apiKeyId) || !trimString(conversationId)) {
    return
  }

  const client = typeof redis.getClientSafe === 'function' ? redis.getClientSafe() : null
  if (!client || typeof client.set !== 'function') {
    return
  }

  await client.set(
    buildConversationKey(apiKeyId, conversationId),
    JSON.stringify(record),
    'EX',
    CONVERSATION_TTL_SECONDS
  )
}

async function prepareRequestBody(body = {}, { apiKeyId } = {}) {
  const state = extractConversationState(body)

  if (!shouldReplayStoredHistory(body, state)) {
    return {
      body,
      requestConversationState: state.conversationId ? state : null,
      replayedFromStore: false
    }
  }

  const record = await loadConversationRecord(apiKeyId, state.conversationId)
  const storedMessages = Array.isArray(record?.messages) ? record.messages : []
  if (storedMessages.length === 0) {
    return {
      body,
      requestConversationState: state,
      replayedFromStore: false
    }
  }

  return {
    body: {
      ...cloneJson(body),
      messages: [...cloneJson(storedMessages), ...cloneJson(body.messages || [])]
    },
    requestConversationState: state,
    replayedFromStore: true
  }
}

async function recordSuccessfulTurn({
  apiKeyId,
  requestBody,
  summaryBlocks,
  requestConversationState,
  responseConversationState,
  accountId,
  now = Date.now()
} = {}) {
  const requestState =
    requestConversationState && typeof requestConversationState === 'object'
      ? requestConversationState
      : extractConversationState(requestBody)
  const requestConversationId = trimString(requestState?.conversationId)
  const responseConversationId = trimString(responseConversationState?.conversationId)
  const assistantMessage = buildAssistantMessage(summaryBlocks)
  const requestMessages = Array.isArray(requestBody?.messages)
    ? cloneJson(requestBody.messages)
    : []

  if (
    !trimString(apiKeyId) ||
    requestMessages.length === 0 ||
    (!requestConversationId && !responseConversationId)
  ) {
    return
  }

  const transcript = assistantMessage ? [...requestMessages, assistantMessage] : requestMessages
  const record = {
    conversationId: requestConversationId || responseConversationId,
    messages: trimStoredMessages(transcript),
    accountId: trimString(accountId),
    updatedAt: new Date(now).toISOString(),
    requestConversationState: requestState || null,
    responseConversationState: responseConversationState || null
  }

  await persistConversationRecord(apiKeyId, requestConversationId || responseConversationId, record)

  if (responseConversationId && responseConversationId !== requestConversationId) {
    await persistConversationRecord(apiKeyId, responseConversationId, {
      ...record,
      conversationId: responseConversationId
    })
  }
}

module.exports = {
  extractConversationState,
  prepareRequestBody,
  recordSuccessfulTurn
}
