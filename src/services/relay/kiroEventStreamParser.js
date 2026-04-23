const crypto = require('crypto')
const kiroPayloadBuilder = require('./kiroPayloadBuilder')
const kiroTokenCounter = require('./kiroTokenCounter')

const KIRO_MAX_CONTEXT_TOKENS = 200000
const THINKING_START_TAG = '<thinking>'
const THINKING_END_TAG = '</thinking>'
const EMBEDDED_TOOL_CALL_PATTERN = /\[Called\s+([A-Za-z0-9_.-]+)\s+with\s+args:\s*/g
const TRAILING_COMMA_PATTERN = /,\s*([}\]])/g
const REQUIRED_FIELDS_BY_TOOL = {
  Write: [['file_path'], ['content']],
  write_to_file: [['path'], ['content']],
  fsWrite: [['path'], ['content']],
  create_file: [['path'], ['content']],
  edit_file: [['path']],
  apply_diff: [['path'], ['diff']],
  str_replace_editor: [['path'], ['old_str'], ['new_str']],
  Bash: [['cmd', 'command']],
  execute: [['command']],
  run_command: [['command']]
}

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeToolInput(input) {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input
  }

  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed) {
      return {}
    }

    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed
      }
    } catch (_) {
      const repaired = tryParseJsonObject(repairEmbeddedToolJson(trimmed))
      if (repaired) {
        return repaired
      }
      return {}
    }
  }

  return {}
}

function tryParseJsonObject(input) {
  if (typeof input !== 'string') {
    return null
  }

  try {
    const parsed = JSON.parse(input)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed
    }
  } catch (_) {
    return null
  }

  return null
}

function escapeControlCharsInJsonStrings(raw) {
  let result = ''
  let inString = false
  let escaped = false

  for (const char of raw) {
    if (escaped) {
      result += char
      escaped = false
      continue
    }

    if (char === '\\' && inString) {
      result += char
      escaped = true
      continue
    }

    if (char === '"') {
      inString = !inString
      result += char
      continue
    }

    if (inString) {
      if (char === '\n') {
        result += '\\n'
        continue
      }
      if (char === '\r') {
        result += '\\r'
        continue
      }
      if (char === '\t') {
        result += '\\t'
        continue
      }
    }

    result += char
  }

  return result
}

function repairEmbeddedToolJson(jsonString = '') {
  const trimmed = trimString(jsonString)
  if (!trimmed) {
    return '{}'
  }

  if (tryParseJsonObject(trimmed)) {
    return trimmed
  }

  let repaired = escapeControlCharsInJsonStrings(trimmed).replace(TRAILING_COMMA_PATTERN, '$1')
  let braceCount = 0
  let bracketCount = 0
  let inString = false
  let escaped = false

  for (const char of repaired) {
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char === '"') {
      inString = !inString
      continue
    }
    if (inString) {
      continue
    }
    if (char === '{') {
      braceCount += 1
    } else if (char === '}') {
      braceCount -= 1
    } else if (char === '[') {
      bracketCount += 1
    } else if (char === ']') {
      bracketCount -= 1
    }
  }

  while (braceCount > 0) {
    repaired += '}'
    braceCount -= 1
  }
  while (bracketCount > 0) {
    repaired += ']'
    bracketCount -= 1
  }

  return tryParseJsonObject(repaired) ? repaired : trimmed
}

function findMatchingBracket(text, startPos) {
  if (startPos >= text.length) {
    return -1
  }

  const openChar = text[startPos]
  const closeChar = openChar === '{' ? '}' : openChar === '[' ? ']' : ''
  if (!closeChar) {
    return -1
  }

  let depth = 1
  let inString = false
  let escaped = false

  for (let index = startPos + 1; index < text.length; index += 1) {
    const char = text[index]

    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\' && inString) {
      escaped = true
      continue
    }
    if (char === '"') {
      inString = !inString
      continue
    }
    if (inString) {
      continue
    }
    if (char === openChar) {
      depth += 1
    } else if (char === closeChar) {
      depth -= 1
      if (depth === 0) {
        return index
      }
    }
  }

  return -1
}

function extractEmbeddedToolCalls(text = '', processedKeys = new Set()) {
  if (!text.includes('[Called')) {
    return { cleanText: text, toolUses: [] }
  }

  const matches = [...text.matchAll(EMBEDDED_TOOL_CALL_PATTERN)]
  if (matches.length === 0) {
    return { cleanText: text, toolUses: [] }
  }

  const toolUses = []
  let cleanText = text

  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index]
    const matchStart = match.index
    const toolName = match[1]
    let jsonStart = matchStart + match[0].length

    while (jsonStart < text.length && /\s/.test(text[jsonStart])) {
      jsonStart += 1
    }
    if (jsonStart >= text.length || text[jsonStart] !== '{') {
      continue
    }

    const jsonEnd = findMatchingBracket(text, jsonStart)
    if (jsonEnd < 0) {
      continue
    }

    let closingBracket = jsonEnd + 1
    while (closingBracket < text.length && text[closingBracket] !== ']') {
      closingBracket += 1
    }
    if (closingBracket >= text.length) {
      continue
    }

    const repairedJson = repairEmbeddedToolJson(text.slice(jsonStart, jsonEnd + 1))
    const input = tryParseJsonObject(repairedJson)
    if (!input) {
      continue
    }

    const dedupeKey = `${toolName}:${repairedJson}`
    if (!processedKeys.has(dedupeKey)) {
      processedKeys.add(dedupeKey)
      toolUses.push(
        createToolUseBlock({
          toolUseId: `toolu_${crypto.randomUUID().slice(0, 12)}`,
          name: toolName,
          input
        })
      )
    }

    cleanText = cleanText.slice(0, matchStart) + cleanText.slice(closingBracket + 1)
  }

  toolUses.reverse()
  return { cleanText, toolUses }
}

function normalizeEmbeddedToolCallBlocks(blocks = [], processedKeys = new Set()) {
  const normalized = []
  let textBuffer = ''

  function flushTextBuffer() {
    if (!textBuffer) {
      return
    }

    const { cleanText, toolUses } = extractEmbeddedToolCalls(textBuffer, processedKeys)
    if (cleanText) {
      normalized.push({ type: 'text', text: cleanText })
    }
    normalized.push(...toolUses)
    textBuffer = ''
  }

  for (const block of blocks) {
    if (block?.type === 'text') {
      textBuffer += String(block.text || '')
      continue
    }

    flushTextBuffer()
    normalized.push(block)
  }

  flushTextBuffer()
  return normalized
}

function deduplicateToolUseBlocks(blocks = []) {
  const normalized = []
  const seenIds = new Set()
  const seenContent = new Set()

  for (const block of blocks) {
    if (block?.type !== 'tool_use') {
      normalized.push(block)
      continue
    }

    const toolUseId = trimString(block.id)
    const contentKey = `${trimString(block.name)}:${JSON.stringify(normalizeToolInput(block.input))}`

    if ((toolUseId && seenIds.has(toolUseId)) || seenContent.has(contentKey)) {
      continue
    }

    if (toolUseId) {
      seenIds.add(toolUseId)
    }
    seenContent.add(contentKey)
    normalized.push(block)
  }

  return normalized
}

function looksLikeTruncatedJson(raw) {
  const trimmed = trimString(raw)
  if (!trimmed || !trimmed.startsWith('{')) {
    return false
  }

  const openBraces = (trimmed.match(/\{/g) || []).length
  const closeBraces = (trimmed.match(/\}/g) || []).length
  const openBrackets = (trimmed.match(/\[/g) || []).length
  const closeBrackets = (trimmed.match(/\]/g) || []).length

  if (openBraces > closeBraces || openBrackets > closeBrackets) {
    return true
  }

  const lastChar = trimmed[trimmed.length - 1]
  if (
    lastChar !== '}' &&
    lastChar !== ']' &&
    (lastChar === '"' || lastChar === ':' || lastChar === ',')
  ) {
    return true
  }

  let inString = false
  let escaped = false
  for (const char of trimmed) {
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char === '"') {
      inString = !inString
    }
  }

  return inString
}

function hasMissingRequiredFields(toolName, inputObject) {
  const requiredGroups = REQUIRED_FIELDS_BY_TOOL[toolName]
  if (
    !requiredGroups ||
    !inputObject ||
    typeof inputObject !== 'object' ||
    Array.isArray(inputObject)
  ) {
    return false
  }

  return requiredGroups.some(
    (group) =>
      !group.some((fieldName) => {
        const value = inputObject[fieldName]
        return value !== undefined && value !== null && trimString(String(value)) !== ''
      })
  )
}

function shouldSuppressToolUse(toolUse = {}) {
  const rawInput = trimString(toolUse.inputBuffer)
  const inputObject =
    toolUse.inputObject &&
    typeof toolUse.inputObject === 'object' &&
    !Array.isArray(toolUse.inputObject)
      ? toolUse.inputObject
      : normalizeToolInput(rawInput)
  const hasRequiredFields = Object.prototype.hasOwnProperty.call(
    REQUIRED_FIELDS_BY_TOOL,
    toolUse.name
  )

  if (!rawInput && hasRequiredFields) {
    return true
  }

  if ((!inputObject || Object.keys(inputObject).length === 0) && looksLikeTruncatedJson(rawInput)) {
    return true
  }

  return hasMissingRequiredFields(toolUse.name, inputObject)
}

function toNumber(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeContextUsagePercentage(value) {
  const numeric = toNumber(value)
  if (numeric === null || numeric < 0) {
    return null
  }

  return numeric <= 1 ? numeric * 100 : numeric
}

function collectOutputText(blocks = []) {
  let output = ''

  for (const block of blocks) {
    if (block?.type === 'text') {
      output += String(block.text || '')
    }
  }

  return output
}

function estimateInputTokensFromContextUsage(contextUsagePercentage) {
  const normalized = normalizeContextUsagePercentage(contextUsagePercentage)
  if (normalized === null) {
    return null
  }

  return Math.max(0, Math.round((normalized / 100) * KIRO_MAX_CONTEXT_TOKENS))
}

function estimateOutputTokens(blocks = [], model = '') {
  const outputText = collectOutputText(blocks)
  if (!outputText) {
    return 0
  }

  return kiroTokenCounter.countTextTokensDetailed(outputText, model).count
}

function createSummaryState({ requestBody = null } = {}) {
  let initialInputTokens = 0
  if (requestBody) {
    try {
      initialInputTokens = Math.max(0, kiroPayloadBuilder.countTokens(requestBody))
    } catch (_) {
      initialInputTokens = 0
    }
  }

  return {
    requestBody,
    blocks: [],
    usage: {
      input_tokens: initialInputTokens,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0
    },
    totalTokens: null,
    stopReason: null,
    contextUsagePercentage: null,
    currentToolUse: null,
    inputUsageSource: initialInputTokens > 0 ? 'local' : null,
    outputUsageSource: null,
    cacheUsageSource: null,
    metering: null,
    responseConversationState: null,
    hasOfficialReasoningEvent: false,
    inThinkingBlock: false,
    pendingAssistantText: '',
    processedToolUseIds: new Set(),
    processedEmbeddedToolUseKeys: new Set()
  }
}

function normalizeConversationState(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return null
  }

  const conversationId = trimString(source.conversationId)
  const continuationId = trimString(source.agentContinuationId || source.continuationId)

  if (!conversationId && !continuationId) {
    return null
  }

  const normalized = {}
  if (conversationId) {
    normalized.conversationId = conversationId
  }
  if (continuationId) {
    normalized.continuationId = continuationId
  }

  return normalized
}

function mergeResponseConversationState(state, frame = {}) {
  const candidates = []

  if (frame && typeof frame === 'object' && !Array.isArray(frame)) {
    candidates.push(frame)

    if (
      typeof frame.type === 'string' &&
      frame[frame.type] &&
      typeof frame[frame.type] === 'object'
    ) {
      candidates.push(frame[frame.type])
    }

    for (const value of Object.values(frame)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        candidates.push(value)
        if (value.conversationState && typeof value.conversationState === 'object') {
          candidates.push(value.conversationState)
        }
        if (
          value.responseConversationState &&
          typeof value.responseConversationState === 'object'
        ) {
          candidates.push(value.responseConversationState)
        }
      }
    }
  }

  for (const candidate of candidates) {
    const normalized = normalizeConversationState(candidate)
    if (!normalized) {
      continue
    }

    state.responseConversationState = {
      ...(state.responseConversationState || {}),
      ...normalized
    }
    return
  }
}

function appendBlock(state, block) {
  if (!block) {
    return []
  }

  state.blocks.push(block)
  return [block]
}

function createToolUseBlock(toolUse = {}) {
  return {
    type: 'tool_use',
    id: toolUse.toolUseId || toolUse.toolUseID || `toolu_${Date.now()}`,
    name: toolUse.name || 'tool',
    input: normalizeToolInput(toolUse.input)
  }
}

function registerToolUseId(state, toolUseId) {
  const normalized = trimString(toolUseId)
  if (!normalized) {
    return false
  }
  if (state.processedToolUseIds.has(normalized)) {
    return false
  }
  state.processedToolUseIds.add(normalized)
  return true
}

function createThinkingBlock(text) {
  return {
    type: 'thinking',
    thinking: text
  }
}

function pendingTagSuffix(buffer, tag) {
  if (!buffer || !tag) {
    return 0
  }

  const maxLength = Math.min(buffer.length, tag.length - 1)
  for (let length = maxLength; length > 0; length -= 1) {
    if (buffer.endsWith(tag.slice(0, length))) {
      return length
    }
  }

  return 0
}

function appendAssistantContent(state, text = '') {
  const emittedBlocks = []
  if (!text) {
    return emittedBlocks
  }

  if (state.hasOfficialReasoningEvent) {
    const visibleText = text
      .replaceAll(THINKING_START_TAG, '')
      .replaceAll(THINKING_END_TAG, '')
      .trim()
    if (visibleText) {
      emittedBlocks.push(...appendBlock(state, { type: 'text', text: visibleText }))
    }
    return emittedBlocks
  }

  let processText = `${state.pendingAssistantText}${text}`
  state.pendingAssistantText = ''

  while (processText.length > 0) {
    if (state.inThinkingBlock) {
      const endIndex = processText.indexOf(THINKING_END_TAG)
      if (endIndex >= 0) {
        const thinkingText = processText.slice(0, endIndex)
        if (thinkingText) {
          emittedBlocks.push(...appendBlock(state, createThinkingBlock(thinkingText)))
        }
        state.inThinkingBlock = false
        processText = processText.slice(endIndex + THINKING_END_TAG.length)
        continue
      }

      const pendingLength = pendingTagSuffix(processText, THINKING_END_TAG)
      const thinkingText = pendingLength > 0 ? processText.slice(0, -pendingLength) : processText
      if (thinkingText) {
        emittedBlocks.push(...appendBlock(state, createThinkingBlock(thinkingText)))
      }
      state.pendingAssistantText = pendingLength > 0 ? processText.slice(-pendingLength) : ''
      processText = ''
      continue
    }

    const startIndex = processText.indexOf(THINKING_START_TAG)
    if (startIndex >= 0) {
      const textBefore = processText.slice(0, startIndex)
      if (textBefore) {
        emittedBlocks.push(...appendBlock(state, { type: 'text', text: textBefore }))
      }
      state.inThinkingBlock = true
      processText = processText.slice(startIndex + THINKING_START_TAG.length)
      continue
    }

    const pendingLength = pendingTagSuffix(processText, THINKING_START_TAG)
    const visibleText = pendingLength > 0 ? processText.slice(0, -pendingLength) : processText
    if (visibleText) {
      emittedBlocks.push(...appendBlock(state, { type: 'text', text: visibleText }))
    }
    state.pendingAssistantText = pendingLength > 0 ? processText.slice(-pendingLength) : ''
    processText = ''
  }

  return emittedBlocks
}

function finalizePendingAssistantContent(state) {
  if (!state.pendingAssistantText) {
    return []
  }

  const text = state.pendingAssistantText
  state.pendingAssistantText = ''

  if (state.inThinkingBlock) {
    return appendBlock(state, createThinkingBlock(text))
  }

  return appendBlock(state, { type: 'text', text })
}

function finalizeCurrentToolUse(state) {
  if (!state.currentToolUse) {
    return []
  }

  const completedToolUseId = state.currentToolUse.toolUseId

  if (shouldSuppressToolUse(state.currentToolUse)) {
    registerToolUseId(state, completedToolUseId)
    state.currentToolUse = null
    return []
  }

  const finalizedBlock = createToolUseBlock({
    toolUseId: state.currentToolUse.toolUseId,
    name: state.currentToolUse.name,
    input: state.currentToolUse.inputObject || state.currentToolUse.inputBuffer
  })

  registerToolUseId(state, completedToolUseId)
  state.currentToolUse = null
  return appendBlock(state, finalizedBlock)
}

function normalizeUsageObject(usage = {}) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {
    return null
  }

  return {
    input_tokens: toNumber(usage.input_tokens ?? usage.inputTokens),
    output_tokens: toNumber(usage.output_tokens ?? usage.outputTokens),
    total_tokens: toNumber(usage.total_tokens ?? usage.totalTokens),
    cache_creation_input_tokens: toNumber(
      usage.cache_creation_input_tokens ??
        usage.cacheWriteInputTokens ??
        usage.cache_write_input_tokens
    ),
    cache_read_input_tokens: toNumber(
      usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? usage.cache_read_input_tokens
    ),
    contextUsagePercentage: normalizeContextUsagePercentage(
      usage.contextUsagePercentage ?? usage.context_usage_percentage
    )
  }
}

function mergeUsageIntoState(state, usage, usageSource = 'upstream') {
  if (!usage) {
    return
  }

  if (usage.input_tokens !== null) {
    state.usage.input_tokens = usage.input_tokens
    state.inputUsageSource = usageSource
  }
  if (usage.output_tokens !== null) {
    state.usage.output_tokens = usage.output_tokens
    state.outputUsageSource = usageSource
  }
  if (usage.cache_creation_input_tokens !== null) {
    state.usage.cache_creation_input_tokens = usage.cache_creation_input_tokens
    state.cacheUsageSource = usageSource
  }
  if (usage.cache_read_input_tokens !== null) {
    state.usage.cache_read_input_tokens = usage.cache_read_input_tokens
    state.cacheUsageSource = usageSource
  }
  if (usage.total_tokens !== null) {
    state.totalTokens = usage.total_tokens
  }
  if (usage.contextUsagePercentage !== null) {
    state.contextUsagePercentage = usage.contextUsagePercentage
  }
}

function handleToolUseFrame(state, frame = {}) {
  const emittedBlocks = []
  const toolUseId = frame.toolUseId || frame.toolUseID || ''
  const name = frame.name || ''
  const { input } = frame
  const stop = frame.stop === true

  if (toolUseId && name) {
    if (state.currentToolUse && state.currentToolUse.toolUseId !== toolUseId) {
      emittedBlocks.push(...finalizeCurrentToolUse(state))
    }

    if (state.processedToolUseIds.has(toolUseId)) {
      return emittedBlocks
    }

    if (!state.currentToolUse) {
      state.currentToolUse = {
        toolUseId,
        name,
        inputBuffer: '',
        inputObject: null
      }
    }
  }

  if (state.currentToolUse) {
    if (typeof input === 'string') {
      state.currentToolUse.inputBuffer += input
    } else if (input && typeof input === 'object' && !Array.isArray(input)) {
      state.currentToolUse.inputObject = input
      state.currentToolUse.inputBuffer = JSON.stringify(input)
    }
  }

  if (stop) {
    emittedBlocks.push(...finalizeCurrentToolUse(state))
  }

  return emittedBlocks
}

function applyFrame(state, frame = {}) {
  const emittedBlocks = []

  if (!frame || typeof frame !== 'object') {
    return emittedBlocks
  }

  mergeResponseConversationState(state, frame)

  if (frame.type === 'assistantResponseEvent') {
    const text =
      typeof frame.text === 'string'
        ? frame.text
        : typeof frame.content === 'string'
          ? frame.content
          : ''
    if (text) {
      emittedBlocks.push(...appendAssistantContent(state, text))
    }

    if (Array.isArray(frame.toolUses)) {
      for (const toolUse of frame.toolUses) {
        if (!registerToolUseId(state, toolUse.toolUseId || toolUse.toolUseID)) {
          continue
        }
        emittedBlocks.push(...appendBlock(state, createToolUseBlock(toolUse)))
      }
    }

    if (typeof frame.stop_reason === 'string' && frame.stop_reason) {
      state.stopReason = frame.stop_reason
    }
    if (typeof frame.stopReason === 'string' && frame.stopReason) {
      state.stopReason = frame.stopReason
    }

    return emittedBlocks
  }

  if (frame.type === 'reasoningContentEvent') {
    state.hasOfficialReasoningEvent = true
    const text =
      typeof frame.text === 'string'
        ? frame.text
        : typeof frame.reasoningContentEvent?.text === 'string'
          ? frame.reasoningContentEvent.text
          : ''
    if (text) {
      emittedBlocks.push(...appendBlock(state, createThinkingBlock(text)))
    }
    return emittedBlocks
  }

  if (frame.type === 'followupPromptEvent') {
    return emittedBlocks
  }

  if (frame.type === 'toolUseEvent') {
    return handleToolUseFrame(state, frame)
  }

  if (frame.type === 'messageStopEvent' || frame.type === 'message_stop') {
    if (typeof frame.stop_reason === 'string' && frame.stop_reason) {
      state.stopReason = frame.stop_reason
    }
    if (typeof frame.stopReason === 'string' && frame.stopReason) {
      state.stopReason = frame.stopReason
    }
    return emittedBlocks
  }

  if (frame.type === 'messageMetadataEvent' || frame.type === 'metadataEvent') {
    const metadata = frame.messageMetadataEvent || frame.metadataEvent || frame
    const tokenUsage = metadata?.tokenUsage
    const normalizedUsage = tokenUsage
      ? normalizeUsageObject({
          inputTokens:
            toNumber(tokenUsage.uncachedInputTokens ?? 0) !== null ||
            toNumber(tokenUsage.cacheReadInputTokens ?? 0) !== null
              ? (Number(tokenUsage.uncachedInputTokens || 0) || 0) +
                (Number(tokenUsage.cacheReadInputTokens || 0) || 0)
              : null,
          outputTokens: tokenUsage.outputTokens,
          totalTokens: tokenUsage.totalTokens,
          cacheReadInputTokens: tokenUsage.cacheReadInputTokens,
          cacheWriteInputTokens: tokenUsage.cacheWriteInputTokens,
          contextUsagePercentage: tokenUsage.contextUsagePercentage
        })
      : normalizeUsageObject(metadata)

    mergeUsageIntoState(state, normalizedUsage, 'upstream')
    return emittedBlocks
  }

  if (frame.type === 'usageEvent' || frame.type === 'usage') {
    const usage = normalizeUsageObject(frame.usage || frame)
    mergeUsageIntoState(state, usage, 'upstream')
    return emittedBlocks
  }

  if (frame.type === 'contextUsageEvent') {
    const contextUsagePercentage = normalizeContextUsagePercentage(
      frame.contextUsageEvent?.contextUsagePercentage ?? frame.contextUsagePercentage
    )
    if (contextUsagePercentage !== null) {
      state.contextUsagePercentage = contextUsagePercentage
    }
    return emittedBlocks
  }

  if (frame.type === 'meteringEvent') {
    const source =
      frame.meteringEvent && typeof frame.meteringEvent === 'object' ? frame.meteringEvent : frame
    const usage = toNumber(source.usage)
    const unit = trimString(source.unit)
    if (usage !== null || unit) {
      state.metering = {
        usage: usage ?? 0,
        unit: unit || null
      }
    }
    return emittedBlocks
  }

  if (frame.type === 'supplementaryWebLinksEvent') {
    const usage = normalizeUsageObject({
      inputTokens: frame.inputTokens,
      outputTokens: frame.outputTokens,
      totalTokens: frame.totalTokens
    })
    mergeUsageIntoState(state, usage, 'upstream')
  }

  return emittedBlocks
}

function resolveUsageSource(state) {
  if (state.inputUsageSource === 'upstream' && state.outputUsageSource === 'upstream') {
    return 'upstream_token_usage'
  }

  if (state.inputUsageSource === 'upstream' || state.outputUsageSource === 'upstream') {
    return 'upstream_hybrid'
  }

  if (state.inputUsageSource === 'context') {
    return 'context_usage_estimate'
  }

  return 'local_estimate'
}

function finalizeSummaryState(state) {
  finalizePendingAssistantContent(state)
  finalizeCurrentToolUse(state)
  state.blocks = normalizeEmbeddedToolCallBlocks(state.blocks, state.processedEmbeddedToolUseKeys)
  state.blocks = deduplicateToolUseBlocks(state.blocks)

  if (state.totalTokens !== null && state.usage.output_tokens <= 0) {
    const derivedOutput =
      state.totalTokens -
      state.usage.input_tokens -
      state.usage.cache_creation_input_tokens -
      state.usage.cache_read_input_tokens

    if (derivedOutput > 0) {
      state.usage.output_tokens = derivedOutput
      state.outputUsageSource = 'upstream'
    }
  }

  if (state.usage.input_tokens <= 0) {
    // Public token accounting should prefer the tokenizer-backed request size.
    // contextUsagePercentage reflects occupied window size and can massively overstate
    // the prompt tokens seen by Claude-compatible clients.
    if (state.requestBody) {
      state.usage.input_tokens = kiroPayloadBuilder.countTokens(state.requestBody)
      state.inputUsageSource = 'local'
    } else {
      const contextEstimate = estimateInputTokensFromContextUsage(state.contextUsagePercentage)
      if (contextEstimate !== null) {
        state.usage.input_tokens = contextEstimate
        state.inputUsageSource = 'context'
      }
    }
  }

  if (state.usage.output_tokens <= 0) {
    state.usage.output_tokens = estimateOutputTokens(state.blocks, state.requestBody?.model)
    if (state.usage.output_tokens > 0) {
      state.outputUsageSource = 'local'
    }
  }

  state.usage.input_tokens = Math.max(0, state.usage.input_tokens || 0)
  state.usage.output_tokens = Math.max(0, state.usage.output_tokens || 0)
  state.usage.cache_creation_input_tokens = Math.max(
    0,
    state.usage.cache_creation_input_tokens || 0
  )
  state.usage.cache_read_input_tokens = Math.max(0, state.usage.cache_read_input_tokens || 0)
  state.stopReason =
    state.stopReason ||
    (state.blocks.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn')

  return {
    blocks: state.blocks,
    usage: state.usage,
    usageSource: resolveUsageSource(state),
    stopReason: state.stopReason,
    contextUsagePercentage: state.contextUsagePercentage,
    metering: state.metering,
    responseConversationState: state.responseConversationState
  }
}

function summarizeFrames(frames = [], options = {}) {
  const state = createSummaryState(options)

  for (const frame of frames) {
    applyFrame(state, frame)
  }

  return finalizeSummaryState(state)
}

function buildMessageStartId() {
  return `msg_${crypto.randomUUID().slice(0, 24)}`
}

function resolveMessageStartModel(requestBody = null) {
  const requestedModel = trimString(requestBody?.model)
  if (requestedModel) {
    return requestedModel
  }

  return kiroPayloadBuilder.resolveModelDescriptor().requestedModelId
}

function resolveMessageStartInputTokens(requestBody = null) {
  if (!requestBody) {
    return 0
  }

  try {
    return Math.max(0, kiroPayloadBuilder.countTokens(requestBody))
  } catch (_) {
    return 0
  }
}

function createMessageStartEvent({ requestBody = null } = {}) {
  return {
    event: 'message_start',
    data: {
      type: 'message_start',
      message: {
        id: buildMessageStartId(),
        type: 'message',
        role: 'assistant',
        content: [],
        model: resolveMessageStartModel(requestBody),
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: resolveMessageStartInputTokens(requestBody),
          output_tokens: 0
        }
      }
    }
  }
}

function buildContentEvents(blocks = [], startIndex = 0) {
  const events = []
  let index = startIndex

  for (const block of blocks) {
    if (block?.type === 'text') {
      events.push({
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index,
          content_block: { type: 'text', text: '' }
        }
      })
      events.push({
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index,
          delta: { type: 'text_delta', text: block.text || '' }
        }
      })
      events.push({
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index }
      })
      index += 1
      continue
    }

    if (block?.type === 'thinking') {
      events.push({
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index,
          content_block: { type: 'thinking', thinking: '' }
        }
      })
      events.push({
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index,
          delta: { type: 'thinking_delta', thinking: block.thinking || '' }
        }
      })
      events.push({
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index }
      })
      index += 1
      continue
    }

    if (block?.type === 'server_tool_use') {
      events.push({
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index,
          content_block: {
            type: 'server_tool_use',
            id: block.id,
            name: block.name || 'web_search',
            input: {}
          }
        }
      })
      events.push({
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index,
          delta: {
            type: 'input_json_delta',
            partial_json: JSON.stringify(normalizeToolInput(block.input))
          }
        }
      })
      events.push({
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index }
      })
      index += 1
      continue
    }

    if (block?.type === 'web_search_tool_result') {
      events.push({
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index,
          content_block: {
            type: 'web_search_tool_result',
            tool_use_id: block.tool_use_id,
            content: Array.isArray(block.content) ? block.content : []
          }
        }
      })
      events.push({
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index }
      })
      index += 1
      continue
    }

    if (block?.type === 'tool_use') {
      const toolInput = normalizeToolInput(block.input)
      events.push({
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index,
          content_block: {
            type: 'tool_use',
            id: block.id,
            name: block.name,
            input: {}
          }
        }
      })
      events.push({
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index,
          delta: {
            type: 'input_json_delta',
            partial_json: JSON.stringify(toolInput)
          }
        }
      })
      events.push({
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index }
      })
      index += 1
    }
  }

  return { events, nextIndex: index }
}

function parseEvents(frames, options = {}) {
  const summary = summarizeFrames(frames, options)
  const contentEvents = buildContentEvents(summary.blocks)

  return [
    createMessageStartEvent(options),
    ...contentEvents.events,
    { event: 'message_stop', data: { type: 'message_stop' } }
  ]
}

function readHeaderValue(buffer, offset, headerType) {
  switch (headerType) {
    case 0:
      return { value: true, nextOffset: offset }
    case 1:
      return { value: false, nextOffset: offset }
    case 2:
      return { value: buffer.readInt8(offset), nextOffset: offset + 1 }
    case 3:
      return { value: buffer.readInt16BE(offset), nextOffset: offset + 2 }
    case 4:
      return { value: buffer.readInt32BE(offset), nextOffset: offset + 4 }
    case 5:
      return { value: Number(buffer.readBigInt64BE(offset)), nextOffset: offset + 8 }
    case 6: {
      const length = buffer.readUInt16BE(offset)
      return {
        value: buffer.slice(offset + 2, offset + 2 + length),
        nextOffset: offset + 2 + length
      }
    }
    case 7: {
      const length = buffer.readUInt16BE(offset)
      return {
        value: buffer.slice(offset + 2, offset + 2 + length).toString('utf8'),
        nextOffset: offset + 2 + length
      }
    }
    case 8:
      return { value: Number(buffer.readBigInt64BE(offset)), nextOffset: offset + 8 }
    case 9:
      return { value: buffer.slice(offset, offset + 16).toString('hex'), nextOffset: offset + 16 }
    default:
      throw new Error(`Unsupported AWS event-stream header type: ${headerType}`)
  }
}

function decodeHeaders(buffer) {
  const headers = {}
  let offset = 0

  while (offset < buffer.length) {
    const nameLength = buffer.readUInt8(offset)
    offset += 1
    const name = buffer.slice(offset, offset + nameLength).toString('utf8')
    offset += nameLength
    const headerType = buffer.readUInt8(offset)
    offset += 1
    const parsed = readHeaderValue(buffer, offset, headerType)
    headers[name] = parsed.value
    offset = parsed.nextOffset
  }

  return headers
}

function normalizeDecodedFrame(eventType, payload) {
  const nestedPayload =
    payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    payload[eventType] &&
    typeof payload[eventType] === 'object' &&
    !Array.isArray(payload[eventType])
      ? payload[eventType]
      : payload

  const normalized = {
    type: eventType
  }

  if (nestedPayload && typeof nestedPayload === 'object' && !Array.isArray(nestedPayload)) {
    Object.assign(normalized, nestedPayload)
  } else if (nestedPayload !== undefined) {
    normalized.value = nestedPayload
  }

  if (!normalized.text && typeof normalized.content === 'string') {
    normalized.text = normalized.content
  }

  return normalized
}

function decodeEventStream(buffer) {
  const source = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || [])
  const frames = []
  let offset = 0

  while (offset + 16 <= source.length) {
    const totalLength = source.readUInt32BE(offset)
    if (!Number.isFinite(totalLength) || totalLength < 16) {
      break
    }
    if (offset + totalLength > source.length) {
      break
    }

    const headersLength = source.readUInt32BE(offset + 4)
    const headersStart = offset + 12
    const headersEnd = headersStart + headersLength
    const payloadEnd = offset + totalLength - 4
    const headers = decodeHeaders(source.slice(headersStart, headersEnd))
    const payloadBuffer = source.slice(headersEnd, payloadEnd)

    let payload = {}
    if (payloadBuffer.length > 0) {
      try {
        payload = JSON.parse(payloadBuffer.toString('utf8'))
      } catch {
        payload = { raw: payloadBuffer.toString('utf8') }
      }
    }

    const eventType = headers[':event-type'] || payload.eventType || payload.type || 'unknown'
    frames.push(normalizeDecodedFrame(String(eventType), payload))
    offset += totalLength
  }

  return {
    frames,
    remainder: source.slice(offset)
  }
}

module.exports = {
  normalizeToolInput,
  createSummaryState,
  applyFrame,
  finalizeSummaryState,
  summarizeFrames,
  buildContentEvents,
  createMessageStartEvent,
  parseEvents,
  decodeEventStream
}
