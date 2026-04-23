const { getEncoding, getEncodingNameForModel } = require('js-tiktoken')

const DEFAULT_ESTIMATE_CHARS_PER_TOKEN = 4
const MAX_TOKENIZER_PAYLOAD_CHARS = 32768
const CLAUDE_LIKE_ADJUSTMENT_FACTOR = 1.1
const MIN_IMAGE_TOKENS = 85
const MAX_IMAGE_TOKENS = 1590
const DEFAULT_IMAGE_TOKENS = 1000

const encoderCache = new Map()

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function estimateTokensFromSerialized(serialized) {
  return Math.max(1, Math.ceil(String(serialized || '').length / DEFAULT_ESTIMATE_CHARS_PER_TOKEN))
}

function estimateImageTokens(width, height) {
  const normalizedWidth = Number(width)
  const normalizedHeight = Number(height)

  if (!Number.isFinite(normalizedWidth) || !Number.isFinite(normalizedHeight)) {
    return DEFAULT_IMAGE_TOKENS
  }

  if (normalizedWidth <= 0 || normalizedHeight <= 0) {
    return DEFAULT_IMAGE_TOKENS
  }

  const tokens = Math.floor((normalizedWidth * normalizedHeight) / 750)
  if (tokens < MIN_IMAGE_TOKENS) {
    return MIN_IMAGE_TOKENS
  }
  if (tokens > MAX_IMAGE_TOKENS) {
    return MAX_IMAGE_TOKENS
  }
  return tokens
}

function addIfNotEmpty(segments, value) {
  const normalized = trimString(value)
  if (normalized) {
    segments.push(normalized)
  }
}

function collectClaudeContent(content, segments, imageTokens) {
  if (!content) {
    return
  }

  if (typeof content === 'string') {
    addIfNotEmpty(segments, content)
    return
  }

  if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') {
        continue
      }

      switch (part.type) {
        case 'text':
          addIfNotEmpty(segments, part.text)
          break
        case 'image':
          imageTokens.total += estimateImageTokens(part?.source?.width, part?.source?.height)
          break
        case 'tool_use':
          addIfNotEmpty(segments, part.id)
          addIfNotEmpty(segments, part.name)
          if (part.input) {
            addIfNotEmpty(segments, JSON.stringify(part.input))
          }
          break
        case 'tool_result':
          addIfNotEmpty(segments, part.tool_use_id)
          collectClaudeContent(part.content, segments, imageTokens)
          break
        case 'thinking':
          addIfNotEmpty(segments, part.thinking)
          break
        default:
          if (typeof part === 'string') {
            addIfNotEmpty(segments, part)
          } else {
            addIfNotEmpty(segments, JSON.stringify(part))
          }
      }
    }
    return
  }

  if (typeof content === 'object') {
    addIfNotEmpty(segments, JSON.stringify(content))
  }
}

function buildSemanticText(body = {}) {
  const segments = []
  const imageTokens = { total: 0 }

  collectClaudeContent(body.system, segments, imageTokens)

  const messages = Array.isArray(body.messages) ? body.messages : []
  for (const message of messages) {
    addIfNotEmpty(segments, message?.role)
    collectClaudeContent(message?.content, segments, imageTokens)
  }

  const tools = Array.isArray(body.tools) ? body.tools : []
  for (const tool of tools) {
    addIfNotEmpty(segments, tool?.name)
    addIfNotEmpty(segments, tool?.description)
    if (tool?.input_schema) {
      addIfNotEmpty(segments, JSON.stringify(tool.input_schema))
    }
  }

  return {
    text: segments.join('\n'),
    imageTokens: imageTokens.total
  }
}

function resolveTokenizerConfig(model) {
  const normalizedModel = trimString(model).toLowerCase()

  if (
    normalizedModel.includes('claude') ||
    normalizedModel.startsWith('kiro-') ||
    normalizedModel.startsWith('amazonq-')
  ) {
    return {
      encodingName: 'cl100k_base',
      adjustmentFactor: CLAUDE_LIKE_ADJUSTMENT_FACTOR
    }
  }

  if (normalizedModel) {
    try {
      return {
        encodingName: getEncodingNameForModel(normalizedModel),
        adjustmentFactor: 1
      }
    } catch (_) {
      // Fall through to the default encoding.
    }
  }

  return {
    encodingName: 'o200k_base',
    adjustmentFactor: 1
  }
}

function getCachedEncoder(encodingName) {
  if (!encoderCache.has(encodingName)) {
    encoderCache.set(encodingName, getEncoding(encodingName))
  }

  return encoderCache.get(encodingName)
}

function countTokensDetailed(body = {}) {
  const serialized = JSON.stringify(body || {})
  if (serialized.length > MAX_TOKENIZER_PAYLOAD_CHARS) {
    return {
      count: estimateTokensFromSerialized(serialized),
      method: 'size_estimate'
    }
  }

  try {
    const { encodingName, adjustmentFactor } = resolveTokenizerConfig(body?.model)
    const encoder = getCachedEncoder(encodingName)
    const { text, imageTokens } = buildSemanticText(body)
    const tokenizedCount = text ? Math.floor(encoder.encode(text).length * adjustmentFactor) : 0

    return {
      count: Math.max(1, tokenizedCount + imageTokens),
      method: 'tokenizer'
    }
  } catch (_) {
    return {
      count: estimateTokensFromSerialized(serialized),
      method: 'size_estimate'
    }
  }
}

function countTextTokensDetailed(text, model) {
  const normalizedText = typeof text === 'string' ? text : String(text || '')
  if (!normalizedText) {
    return { count: 0, method: 'empty' }
  }

  if (normalizedText.length > MAX_TOKENIZER_PAYLOAD_CHARS) {
    return {
      count: estimateTokensFromSerialized(normalizedText),
      method: 'size_estimate'
    }
  }

  try {
    const { encodingName } = resolveTokenizerConfig(model)
    const encoder = getCachedEncoder(encodingName)

    return {
      count: Math.max(1, encoder.encode(normalizedText).length),
      method: 'tokenizer'
    }
  } catch (_) {
    return {
      count: estimateTokensFromSerialized(normalizedText),
      method: 'size_estimate'
    }
  }
}

function resetEncoderCacheForTests() {
  encoderCache.clear()
}

module.exports = {
  MAX_TOKENIZER_PAYLOAD_CHARS,
  countTokensDetailed,
  countTextTokensDetailed,
  resetEncoderCacheForTests
}
