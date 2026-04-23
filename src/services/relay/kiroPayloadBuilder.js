const crypto = require('crypto')

const kiroTokenCounter = require('./kiroTokenCounter')
const kiroWebSearchService = require('./kiroWebSearchService')

const DEFAULT_MODEL_ID = 'kiro-claude-sonnet-4-5'
const DEFAULT_USER_CONTENT = 'Continue'
const DEFAULT_TOOL_RESULT_CONTENT = 'Tool results provided.'
const DEFAULT_ASSISTANT_CONTENT = '.'
const MAX_TOOL_DESCRIPTION_BYTES = 10237
const TRUNCATED_TOOL_DESCRIPTION_SUFFIX = '... (description truncated)'
const AGENTIC_SYSTEM_PROMPT = `
# CRITICAL: CHUNKED WRITE PROTOCOL (MANDATORY)

You MUST follow these rules for ALL file operations. Violation causes server timeouts and task failure.

## ABSOLUTE LIMITS
- **MAXIMUM 350 LINES** per single write/edit operation - NO EXCEPTIONS
- **RECOMMENDED 300 LINES** or less for optimal performance
- **NEVER** write entire files in one operation if >300 lines

## MANDATORY CHUNKED WRITE STRATEGY

### For NEW FILES (>300 lines total):
1. FIRST: Write initial chunk (first 250-300 lines) using write_to_file/fsWrite
2. THEN: Append remaining content in 250-300 line chunks using file append operations
3. REPEAT: Continue appending until complete

### For EDITING EXISTING FILES:
1. Use surgical edits (apply_diff/targeted edits) - change ONLY what's needed
2. NEVER rewrite entire files - use incremental modifications
3. Split large refactors into multiple small, focused edits

### For LARGE CODE GENERATION:
1. Generate in logical sections (imports, types, functions separately)
2. Write each section as a separate operation
3. Use append operations for subsequent sections

## EXAMPLES OF CORRECT BEHAVIOR

✅ CORRECT: Writing a 600-line file
- Operation 1: Write lines 1-300 (initial file creation)
- Operation 2: Append lines 301-600

✅ CORRECT: Editing multiple functions
- Operation 1: Edit function A
- Operation 2: Edit function B
- Operation 3: Edit function C

❌ WRONG: Writing 500 lines in single operation → TIMEOUT
❌ WRONG: Rewriting entire file to change 5 lines → TIMEOUT
❌ WRONG: Generating massive code blocks without chunking → TIMEOUT

## WHY THIS MATTERS
- Server has 2-3 minute timeout for operations
- Large writes exceed timeout and FAIL completely
- Chunked writes are FASTER and more RELIABLE
- Failed writes waste time and require retry

REMEMBER: When in doubt, write LESS per operation. Multiple small operations > one large operation.`
const DEFAULT_THINKING = {
  min: 1024,
  max: 32000,
  zero_allowed: true,
  dynamic_allowed: true
}

const BASE_MODELS = [
  {
    id: 'kiro-auto',
    runtimeId: 'auto',
    aliases: ['amazonq-auto', 'auto'],
    listAgentic: false,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro Auto',
    description: 'Automatic model selection by Kiro',
    contextLength: 200000,
    maxCompletionTokens: 64000,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-claude-opus-4-6',
    runtimeId: 'claude-opus-4.6',
    aliases: ['amazonq-claude-opus-4-6', 'claude-opus-4-6', 'claude-opus-4.6'],
    listAgentic: true,
    listChat: false,
    created: 1736899200,
    type: 'kiro',
    displayName: 'Kiro Claude Opus 4.6',
    description: 'Claude Opus 4.6 via Kiro (2.2x credit)',
    contextLength: 200000,
    maxCompletionTokens: 64000,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-claude-sonnet-4-6',
    runtimeId: 'claude-sonnet-4.6',
    aliases: ['amazonq-claude-sonnet-4-6', 'claude-sonnet-4-6', 'claude-sonnet-4.6'],
    listAgentic: true,
    listChat: false,
    created: 1739836800,
    type: 'kiro',
    displayName: 'Kiro Claude Sonnet 4.6',
    description: 'Claude Sonnet 4.6 via Kiro (1.3x credit)',
    contextLength: 200000,
    maxCompletionTokens: 64000,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-claude-opus-4-5',
    runtimeId: 'claude-opus-4.5',
    aliases: [
      'amazonq-claude-opus-4-5',
      'claude-opus-4-5',
      'claude-opus-4-5-20251101',
      'claude-opus-4.5'
    ],
    listAgentic: true,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro Claude Opus 4.5',
    description: 'Claude Opus 4.5 via Kiro (2.2x credit)',
    contextLength: 200000,
    maxCompletionTokens: 64000,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-claude-sonnet-4-5',
    runtimeId: 'claude-sonnet-4.5',
    aliases: [
      'amazonq-claude-sonnet-4-5',
      'amazonq-claude-sonnet-4-5-20250929',
      'claude-sonnet-4-5',
      'claude-sonnet-4-5-20250929',
      'claude-sonnet-4.5'
    ],
    listAgentic: true,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro Claude Sonnet 4.5',
    description: 'Claude Sonnet 4.5 via Kiro (1.3x credit)',
    contextLength: 200000,
    maxCompletionTokens: 64000,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-claude-sonnet-4',
    runtimeId: 'claude-sonnet-4',
    aliases: [
      'amazonq-claude-sonnet-4',
      'amazonq-claude-sonnet-4-20250514',
      'claude-sonnet-4',
      'claude-sonnet-4-20250514'
    ],
    listAgentic: true,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro Claude Sonnet 4',
    description: 'Claude Sonnet 4 via Kiro (1.3x credit)',
    contextLength: 200000,
    maxCompletionTokens: 64000,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-claude-haiku-4-5',
    runtimeId: 'claude-haiku-4.5',
    aliases: [
      'amazonq-claude-haiku-4-5',
      'claude-haiku-4-5',
      'claude-haiku-4-5-20251001',
      'claude-haiku-4.5'
    ],
    listAgentic: true,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro Claude Haiku 4.5',
    description: 'Claude Haiku 4.5 via Kiro (0.4x credit)',
    contextLength: 200000,
    maxCompletionTokens: 64000,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-deepseek-3-2',
    runtimeId: 'deepseek-3.2',
    aliases: ['deepseek-3-2', 'deepseek-3.2', 'deepseek-v3-2', 'deepseek-v3.2'],
    listAgentic: true,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro DeepSeek 3.2',
    description: 'DeepSeek 3.2 via Kiro',
    contextLength: 128000,
    maxCompletionTokens: 32768,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-minimax-m2-1',
    runtimeId: 'minimax-m2.1',
    aliases: ['minimax-m2-1', 'minimax-m2.1'],
    listAgentic: true,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro MiniMax M2.1',
    description: 'MiniMax M2.1 via Kiro',
    contextLength: 200000,
    maxCompletionTokens: 64000,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-qwen3-coder-next',
    runtimeId: 'qwen3-coder-next',
    aliases: ['qwen3-coder-next'],
    listAgentic: true,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro Qwen3 Coder Next',
    description: 'Qwen3 Coder Next via Kiro',
    contextLength: 128000,
    maxCompletionTokens: 32768,
    thinking: DEFAULT_THINKING
  },
  {
    id: 'kiro-gpt-4o',
    runtimeId: 'gpt-4o',
    aliases: ['gpt-4o'],
    listAgentic: false,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro GPT-4o',
    description: 'OpenAI GPT-4o via Kiro',
    contextLength: 128000,
    maxCompletionTokens: 16384
  },
  {
    id: 'kiro-gpt-4',
    runtimeId: 'gpt-4',
    aliases: ['gpt-4'],
    listAgentic: false,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro GPT-4',
    description: 'OpenAI GPT-4 via Kiro',
    contextLength: 128000,
    maxCompletionTokens: 8192
  },
  {
    id: 'kiro-gpt-4-turbo',
    runtimeId: 'gpt-4-turbo',
    aliases: ['gpt-4-turbo'],
    listAgentic: false,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro GPT-4 Turbo',
    description: 'OpenAI GPT-4 Turbo via Kiro',
    contextLength: 128000,
    maxCompletionTokens: 16384
  },
  {
    id: 'kiro-gpt-3-5-turbo',
    runtimeId: 'gpt-3.5-turbo',
    aliases: ['gpt-3-5-turbo', 'gpt-3.5-turbo'],
    listAgentic: false,
    listChat: false,
    created: 1732752000,
    type: 'kiro',
    displayName: 'Kiro GPT-3.5 Turbo',
    description: 'OpenAI GPT-3.5 Turbo via Kiro',
    contextLength: 16384,
    maxCompletionTokens: 4096
  }
]

const MODEL_LOOKUP = new Map()
for (const definition of BASE_MODELS) {
  MODEL_LOOKUP.set(definition.id, definition)
  MODEL_LOOKUP.set(definition.runtimeId, definition)
  for (const alias of definition.aliases) {
    MODEL_LOOKUP.set(alias, definition)
  }
}

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeAuthenticationMethod(value) {
  const normalized = trimString(value).toLowerCase()
  if (normalized === 'builder-id' || normalized === 'builder_id') {
    return 'builder_id'
  }
  if (normalized === 'idc') {
    return 'idc'
  }
  return normalized
}

function normalizeAuthType(value) {
  return trimString(value).toLowerCase()
}

function listSupportedModelIds() {
  const ids = []

  for (const definition of BASE_MODELS) {
    ids.push(definition.id)
    if (definition.listAgentic) {
      ids.push(`${definition.id}-agentic`)
    }
    if (definition.listChat) {
      ids.push(`${definition.id}-chat`)
    }
  }

  return ids
}

function cloneThinkingSupport(thinking) {
  return thinking ? { ...thinking } : undefined
}

function buildAgenticDescription(definition) {
  return `${definition.displayName.replace(/^Kiro\s+/, '')} optimized for coding agents (chunked writes)`
}

function buildPublicModelObject(definition, { agentic = false } = {}) {
  const model = {
    id: agentic ? `${definition.id}-agentic` : definition.id,
    object: 'model',
    created: definition.created,
    owned_by: 'aws',
    type: definition.type,
    display_name: agentic ? `${definition.displayName} (Agentic)` : definition.displayName,
    description: agentic ? buildAgenticDescription(definition) : definition.description,
    context_length: definition.contextLength,
    max_completion_tokens: definition.maxCompletionTokens
  }

  const thinking = cloneThinkingSupport(definition.thinking)
  if (thinking) {
    model.thinking = thinking
  }

  return model
}

function buildModelObjects() {
  const models = []

  for (const definition of BASE_MODELS) {
    models.push(buildPublicModelObject(definition))
    if (definition.listAgentic) {
      models.push(buildPublicModelObject(definition, { agentic: true }))
    }
    if (definition.listChat) {
      models.push({
        ...buildPublicModelObject(definition),
        id: `${definition.id}-chat`
      })
    }
  }

  return models
}

function resolveModelDescriptor(modelId) {
  const normalized = trimString(modelId) || DEFAULT_MODEL_ID
  const isAgentic = normalized.endsWith('-agentic')
  const isChatOnly = normalized.endsWith('-chat')
  const baseId = normalized.replace(/-(agentic|chat)$/, '')
  const direct = MODEL_LOOKUP.get(baseId)

  if (direct) {
    return {
      requestedModelId: normalized,
      exposedModelId: direct.id,
      runtimeId: direct.runtimeId,
      isAgentic,
      isChatOnly
    }
  }

  const withoutPrefix = baseId.replace(/^(kiro|amazonq)-/, '')
  const transformed = withoutPrefix.replace(
    /^claude-(opus|sonnet|haiku)-(?:(\d)-(\d))(?:-\d{8})?$/,
    'claude-$1-$2.$3'
  )
  const transformedMatch = MODEL_LOOKUP.get(transformed)

  let smartRuntimeId = transformed
  const lowered = withoutPrefix.toLowerCase()
  if (lowered === 'auto') {
    smartRuntimeId = 'auto'
  } else if (lowered.includes('haiku')) {
    smartRuntimeId = 'claude-haiku-4.5'
  } else if (lowered.includes('sonnet')) {
    if (lowered.includes('3-7') || lowered.includes('3.7')) {
      smartRuntimeId = 'claude-3-7-sonnet-20250219'
    } else if (lowered.includes('4-6') || lowered.includes('4.6')) {
      smartRuntimeId = 'claude-sonnet-4.6'
    } else if (lowered.includes('4-5') || lowered.includes('4.5')) {
      smartRuntimeId = 'claude-sonnet-4.5'
    } else {
      smartRuntimeId = 'claude-sonnet-4'
    }
  } else if (lowered.includes('opus')) {
    if (lowered.includes('4-6') || lowered.includes('4.6')) {
      smartRuntimeId = 'claude-opus-4.6'
    } else {
      smartRuntimeId = 'claude-opus-4.5'
    }
  } else if (lowered.includes('deepseek')) {
    smartRuntimeId = 'deepseek-3.2'
  } else if (lowered.includes('minimax') || lowered.includes('m2-1') || lowered.includes('m2.1')) {
    smartRuntimeId = 'minimax-m2.1'
  } else if (lowered.includes('qwen')) {
    smartRuntimeId = 'qwen3-coder-next'
  } else if (lowered.startsWith('gpt-4o')) {
    smartRuntimeId = 'gpt-4o'
  } else if (lowered.startsWith('gpt-4-turbo')) {
    smartRuntimeId = 'gpt-4-turbo'
  } else if (lowered.startsWith('gpt-4')) {
    smartRuntimeId = 'gpt-4'
  } else if (lowered.includes('gpt-3-5') || lowered.includes('gpt-3.5')) {
    smartRuntimeId = 'gpt-3.5-turbo'
  } else {
    smartRuntimeId = 'claude-sonnet-4.5'
  }

  const fallback = transformedMatch || MODEL_LOOKUP.get(smartRuntimeId)

  return {
    requestedModelId: normalized,
    exposedModelId: fallback?.id || baseId,
    runtimeId: fallback?.runtimeId || smartRuntimeId,
    isAgentic,
    isChatOnly
  }
}

function normalizeModelId(modelId) {
  return resolveModelDescriptor(modelId).runtimeId
}

function shouldSuppressProfileArn(account = {}) {
  const authenticationMethod = normalizeAuthenticationMethod(
    account.authenticationMethod || account.authMethod || account.method
  )
  const authType = normalizeAuthType(account.authType || account.auth_type)

  return authenticationMethod === 'builder_id' || authType === 'aws_sso_oidc'
}

function resolveProfileArn(account = {}) {
  if (shouldSuppressProfileArn(account)) {
    return ''
  }

  return trimString(account.profileArn || account.profile_arn)
}

function extractTextSegments(content) {
  if (Array.isArray(content)) {
    return content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text.trim())
      .filter(Boolean)
  }

  if (typeof content === 'string') {
    const normalized = content.trim()
    return normalized ? [normalized] : []
  }

  return []
}

function extractTextContent(content) {
  return extractTextSegments(content).join('')
}

function extractSystemText(system) {
  if (typeof system === 'string') {
    return system.trim()
  }

  return extractTextContent(system)
}

function buildTimestampContext(now = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'short'
  })
  const parts = formatter.formatToParts(now)
  const lookup = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const timestamp = `${lookup.year}-${lookup.month}-${lookup.day} ${lookup.hour}:${lookup.minute}:${lookup.second} ${lookup.timeZoneName}`
  return `[Context: Current time is ${timestamp}]`
}

function getHeaderValue(headers, name) {
  if (!headers) {
    return ''
  }

  const direct = headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()]
  if (Array.isArray(direct)) {
    return trimString(direct[0])
  }
  if (typeof direct === 'string') {
    return trimString(direct)
  }
  if (typeof headers.get === 'function') {
    return trimString(headers.get(name) || headers.get(name.toLowerCase()))
  }

  return ''
}

function hasThinkingTagInBody(body = {}) {
  const raw = JSON.stringify(body || {})
  return raw.includes('<thinking_mode>') || raw.includes('<max_thinking_length>')
}

function isThinkingEnabled(body = {}, options = {}) {
  const anthropicBeta = getHeaderValue(options.headers, 'Anthropic-Beta')
  if (anthropicBeta && anthropicBeta.includes('interleaved-thinking')) {
    return true
  }

  const thinking = body?.thinking
  if (thinking && typeof thinking === 'object') {
    const thinkingType = trimString(thinking.type).toLowerCase()
    if (thinkingType === 'enabled') {
      const budgetTokens = Number(thinking.budget_tokens)
      if (Number.isFinite(budgetTokens) && budgetTokens <= 0) {
        return false
      }
      return true
    }
  }

  const reasoningEffort = trimString(body?.reasoning_effort).toLowerCase()
  if (reasoningEffort && reasoningEffort !== 'none') {
    return true
  }

  if (hasThinkingTagInBody(body)) {
    return false
  }

  const model = trimString(body?.model).toLowerCase()
  return model.includes('thinking') || model.includes('-reason')
}

function wrapSystemPromptBlock(systemPrompt) {
  const normalized = trimString(systemPrompt)
  if (!normalized) {
    return ''
  }

  return `--- SYSTEM PROMPT ---\n${normalized}\n--- END SYSTEM PROMPT ---`
}

function extractToolChoiceHint(toolChoice = {}) {
  if (!toolChoice || typeof toolChoice !== 'object' || Array.isArray(toolChoice)) {
    return ''
  }

  const type = trimString(toolChoice.type)
  if (type === 'any') {
    return '[INSTRUCTION: You MUST use at least one of the available tools to respond. Do not respond with text only - always make a tool call.]'
  }

  if (type === 'tool') {
    const name = trimString(toolChoice.name)
    if (name) {
      return `[INSTRUCTION: You MUST use the tool named '${name}' to respond. Do not use any other tool or respond with text only.]`
    }
  }

  return ''
}

function buildSystemPrompt(body = {}, descriptor = {}, options = {}) {
  let systemPrompt = extractSystemText(body.system)
  const timestampContext = buildTimestampContext()

  if (systemPrompt) {
    systemPrompt = `${timestampContext}\n\n${systemPrompt}`
  } else {
    systemPrompt = timestampContext
  }

  if (descriptor.isAgentic) {
    systemPrompt += `\n${AGENTIC_SYSTEM_PROMPT}`
  }

  const toolChoiceHint = extractToolChoiceHint(body.tool_choice)
  if (toolChoiceHint) {
    systemPrompt += `\n${toolChoiceHint}`
  }

  if (isThinkingEnabled(body, options) && !hasThinkingTagInBody(body)) {
    systemPrompt = `<thinking_mode>enabled</thinking_mode>
<max_thinking_length>16000</max_thinking_length>

${systemPrompt}`
  }

  return systemPrompt
}

function shortenToolNameIfNeeded(name) {
  if (name.length <= 64) {
    return name
  }

  if (name.startsWith('mcp__')) {
    const lastSeparatorIndex = name.lastIndexOf('__')
    if (lastSeparatorIndex > 0) {
      const candidate = `mcp__${name.slice(lastSeparatorIndex + 2)}`
      return candidate.length > 64 ? candidate.slice(0, 64) : candidate
    }
  }

  return name.slice(0, 64)
}

function normalizeToolName(name) {
  const normalized = trimString(name)
  if (!normalized) {
    return ''
  }

  const renamed = normalized === 'web_search' ? 'remote_web_search' : normalized
  return shortenToolNameIfNeeded(renamed)
}

function truncateUtf8WithSuffix(value, maxBytes, suffix = '') {
  const normalized = trimString(value)
  if (!normalized) {
    return normalized
  }

  if (Buffer.byteLength(normalized, 'utf8') <= maxBytes) {
    return normalized
  }

  let truncated = normalized
  while (truncated && Buffer.byteLength(`${truncated}${suffix}`, 'utf8') > maxBytes) {
    truncated = truncated.slice(0, -1)
  }

  return `${truncated}${suffix}` || suffix
}

function normalizeToolDescription(description, name, originalName = '') {
  let resolvedDescription = ''

  if (trimString(originalName) === 'web_search' || name === 'remote_web_search') {
    resolvedDescription =
      kiroWebSearchService.getCachedWebSearchDescription() ||
      kiroWebSearchService.REMOTE_WEB_SEARCH_DESCRIPTION
  } else {
    const normalized = trimString(description)
    resolvedDescription = normalized || `Tool: ${name}`
  }

  return truncateUtf8WithSuffix(
    resolvedDescription,
    MAX_TOOL_DESCRIPTION_BYTES,
    TRUNCATED_TOOL_DESCRIPTION_SUFFIX
  )
}

function normalizeInputSchema(inputSchema) {
  if (inputSchema && typeof inputSchema === 'object' && !Array.isArray(inputSchema)) {
    return inputSchema
  }

  return {
    type: 'object',
    properties: {}
  }
}

function convertTools(tools) {
  if (!Array.isArray(tools)) {
    return []
  }

  return tools
    .filter((tool) => tool && typeof tool === 'object' && typeof tool.name === 'string')
    .map((tool) => {
      const name = normalizeToolName(tool.name)
      return {
        toolSpecification: {
          name,
          description: normalizeToolDescription(tool.description, name, tool.name),
          inputSchema: {
            json: normalizeInputSchema(tool.input_schema)
          }
        }
      }
    })
    .filter((tool) => tool.toolSpecification.name)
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
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  return {}
}

function extractToolResultText(content) {
  if (Array.isArray(content)) {
    const segments = []
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        const normalized = part.text.trim()
        if (normalized) {
          segments.push(normalized)
        }
      } else if (typeof part === 'string') {
        const normalized = part.trim()
        if (normalized) {
          segments.push(normalized)
        }
      }
    }

    if (segments.length > 0) {
      return segments
    }
  }

  if (typeof content === 'string') {
    const normalized = content.trim()
    if (normalized) {
      return [normalized]
    }
  }

  return ['Tool use was cancelled by the user']
}

function extractToolResults(content) {
  if (!Array.isArray(content)) {
    return []
  }

  const results = []
  const seen = new Set()

  for (const part of content) {
    if (part?.type !== 'tool_result') {
      continue
    }

    const toolUseId = trimString(part.tool_use_id || part.toolUseId)
    if (!toolUseId || seen.has(toolUseId)) {
      continue
    }
    seen.add(toolUseId)

    results.push({
      toolUseId,
      status: part.is_error ? 'error' : 'success',
      content: extractToolResultText(part.content).map((text) => ({ text }))
    })
  }

  return results
}

function extractImages(content) {
  if (!Array.isArray(content)) {
    return []
  }

  const images = []
  for (const part of content) {
    if (part?.type !== 'image') {
      continue
    }

    const mediaType = trimString(part.source?.media_type)
    const data = trimString(part.source?.data)
    const format = mediaType.split('/').pop()
    if (format && data) {
      images.push({
        format,
        source: { bytes: data }
      })
    }
  }

  return images
}

function convertAssistantToolUses(content) {
  if (!Array.isArray(content)) {
    return []
  }

  return content
    .filter((part) => part?.type === 'tool_use' && typeof part.name === 'string')
    .map((part) => ({
      toolUseId: trimString(part.id) || `toolu_${crypto.randomUUID()}`,
      name: normalizeToolName(part.name),
      input: normalizeToolInput(part.input)
    }))
}

function parseUserMessage(message = {}) {
  return {
    role: 'user',
    text: extractTextContent(message.content),
    images: extractImages(message.content),
    toolResults: extractToolResults(message.content)
  }
}

function parseAssistantMessage(message = {}) {
  return {
    role: 'assistant',
    text: extractTextContent(message.content),
    toolUses: convertAssistantToolUses(message.content)
  }
}

function normalizeMessages(messages = []) {
  const normalized = Array.isArray(messages)
    ? messages.filter(
        (message) => message && (message.role === 'user' || message.role === 'assistant')
      )
    : []

  if (normalized.length > 0 && normalized[0].role === 'assistant') {
    return [{ role: 'user', content: '.' }, ...normalized]
  }

  return normalized
}

function stringifyToolResultContent(content) {
  return extractToolResultText(content).join('\n')
}

function hasHistoryToolResults(messages = []) {
  return messages.slice(0, -1).some((message) => {
    if (!Array.isArray(message?.content)) {
      return false
    }

    return message.content.some((part) => part?.type === 'tool_result')
  })
}

function shouldFlattenHistoryToolContext(messages = [], tools = []) {
  if (tools.length > 0 || messages.length === 0) {
    return false
  }

  const lastMessage = messages[messages.length - 1]
  if (!lastMessage || lastMessage.role !== 'user') {
    return false
  }

  if (extractToolResults(lastMessage.content).length > 0) {
    return false
  }

  return hasHistoryToolResults(messages)
}

function cloneContentBlock(block) {
  if (!block || typeof block !== 'object') {
    return block
  }

  return JSON.parse(JSON.stringify(block))
}

function flattenHistoryToolContext(messages = []) {
  if (messages.length === 0) {
    return messages
  }

  const lastIndex = messages.length - 1

  return messages.map((message, index) => {
    if (!message || index === lastIndex || !Array.isArray(message.content)) {
      return message
    }

    const nextContent = []

    for (const part of message.content) {
      if (part?.type === 'tool_use') {
        continue
      }

      if (part?.type === 'tool_result') {
        nextContent.push({
          type: 'text',
          text: stringifyToolResultContent(part.content)
        })
        continue
      }

      nextContent.push(cloneContentBlock(part))
    }

    return {
      ...message,
      content: nextContent
    }
  })
}

function normalizeContentBlocks(content) {
  if (Array.isArray(content)) {
    return content.map((part) => cloneContentBlock(part))
  }

  if (typeof content === 'string') {
    return [{ type: 'text', text: content }]
  }

  return []
}

function mergeMessageContent(firstContent, secondContent) {
  const firstBlocks = normalizeContentBlocks(firstContent)
  const secondBlocks = normalizeContentBlocks(secondContent)

  if (
    firstBlocks.length > 0 &&
    secondBlocks.length > 0 &&
    firstBlocks[firstBlocks.length - 1]?.type === 'text' &&
    secondBlocks[0]?.type === 'text'
  ) {
    firstBlocks[firstBlocks.length - 1].text = `${trimString(
      firstBlocks[firstBlocks.length - 1].text
    )}\n${trimString(secondBlocks[0].text)}`.trim()
    secondBlocks.shift()
  }

  return [...firstBlocks, ...secondBlocks]
}

function mergeAdjacentMessages(messages = []) {
  const merged = []

  for (const message of messages) {
    const lastMessage = merged[merged.length - 1]
    if (!lastMessage || lastMessage.role !== message.role) {
      merged.push(message)
      continue
    }

    merged[merged.length - 1] = {
      ...lastMessage,
      ...message,
      content: mergeMessageContent(lastMessage.content, message.content)
    }
  }

  return merged
}

function extractMetadataFromMessages(messages = [], key) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const direct = trimString(message?.additional_kwargs?.[key])
    if (direct) {
      return direct
    }

    const nested = trimString(message?.additional_kwargs?.metadata?.[key])
    if (nested) {
      return nested
    }

    const metadata = trimString(message?.metadata?.[key])
    if (metadata) {
      return metadata
    }
  }

  return ''
}

function filterToolResults(toolResults = [], validToolUseIds = new Set()) {
  return toolResults.filter((toolResult) => validToolUseIds.has(toolResult.toolUseId))
}

function mergeSystemAndUserText(systemPrompt, userText, fallbackText) {
  const segments = []
  const wrappedSystemPrompt = wrapSystemPromptBlock(systemPrompt)
  if (wrappedSystemPrompt) {
    segments.push(wrappedSystemPrompt)
  }
  if (userText) {
    segments.push(userText)
  } else if (fallbackText) {
    segments.push(fallbackText)
  }
  return segments.join('\n\n').trim()
}

function buildUserMessage(parsedMessage = {}, options = {}) {
  const {
    modelId,
    origin,
    systemPrompt = '',
    tools = [],
    validToolUseIds = new Set(),
    fallbackText = DEFAULT_USER_CONTENT
  } = options

  const filteredToolResults = filterToolResults(parsedMessage.toolResults, validToolUseIds)
  const hasStructuredContent = filteredToolResults.length > 0 || parsedMessage.images.length > 0
  const content = mergeSystemAndUserText(
    systemPrompt,
    parsedMessage.text,
    hasStructuredContent ? DEFAULT_TOOL_RESULT_CONTENT : fallbackText
  )

  const userInputMessage = {
    content,
    modelId,
    origin
  }

  if (parsedMessage.images.length > 0) {
    userInputMessage.images = parsedMessage.images
  }

  const context = {}
  if (tools.length > 0) {
    context.tools = tools
  }
  if (filteredToolResults.length > 0) {
    context.toolResults = filteredToolResults
  }
  if (Object.keys(context).length > 0) {
    userInputMessage.userInputMessageContext = context
  }

  return { userInputMessage }
}

function buildAssistantMessage(parsedMessage = {}) {
  const assistantResponseMessage = {
    content: trimString(parsedMessage.text) || DEFAULT_ASSISTANT_CONTENT
  }

  if (parsedMessage.toolUses.length > 0) {
    assistantResponseMessage.toolUses = parsedMessage.toolUses
  }

  return { assistantResponseMessage }
}

function buildContinueMessage({ modelId, origin, systemPrompt = '' } = {}) {
  return {
    userInputMessage: {
      content: mergeSystemAndUserText(systemPrompt, '', DEFAULT_USER_CONTENT),
      modelId,
      origin
    }
  }
}

function buildCurrentMessage(body = {}, options = {}) {
  const descriptor = resolveModelDescriptor(body.model || DEFAULT_MODEL_ID)
  const normalizedMessages = normalizeMessages(body.messages)
  const tools = descriptor.isChatOnly ? [] : convertTools(body.tools)
  const mergedMessages = mergeAdjacentMessages(normalizedMessages)
  const historyCompatibleMessages = shouldFlattenHistoryToolContext(mergedMessages, tools)
    ? flattenHistoryToolContext(mergedMessages)
    : mergedMessages
  const parsedMessages = historyCompatibleMessages.map((message) =>
    message.role === 'assistant' ? parseAssistantMessage(message) : parseUserMessage(message)
  )
  const validToolUseIds = new Set(
    parsedMessages
      .filter((message) => message.role === 'assistant')
      .flatMap((message) => message.toolUses.map((toolUse) => toolUse.toolUseId))
  )
  const systemPrompt = buildSystemPrompt(body, descriptor, options)
  const history = []
  let currentMessage = buildContinueMessage({
    modelId: descriptor.runtimeId,
    origin: 'AI_EDITOR',
    systemPrompt
  })

  parsedMessages.forEach((message, index) => {
    const isLastMessage = index === parsedMessages.length - 1

    if (message.role === 'assistant') {
      const assistantMessage = buildAssistantMessage(message)
      history.push(assistantMessage)
      if (isLastMessage) {
        currentMessage = buildContinueMessage({
          modelId: descriptor.runtimeId,
          origin: 'AI_EDITOR',
          systemPrompt
        })
      }
      return
    }

    const builtUserMessage = buildUserMessage(message, {
      modelId: descriptor.runtimeId,
      origin: 'AI_EDITOR',
      systemPrompt: isLastMessage ? systemPrompt : '',
      tools: isLastMessage ? tools : [],
      validToolUseIds,
      fallbackText: DEFAULT_USER_CONTENT
    })

    if (isLastMessage) {
      currentMessage = builtUserMessage
    } else {
      history.push(builtUserMessage)
    }
  })

  return {
    descriptor,
    currentMessage,
    history,
    conversationId:
      extractMetadataFromMessages(historyCompatibleMessages, 'conversationId') ||
      crypto.randomUUID(),
    continuationId: extractMetadataFromMessages(historyCompatibleMessages, 'continuationId')
  }
}

function buildInferenceConfig(body = {}) {
  const rawMaxTokens = Number(body.max_tokens)
  const hasPositiveMaxTokens = Number.isFinite(rawMaxTokens) && rawMaxTokens > 0
  const shouldUseMaximum = rawMaxTokens === -1
  const hasTemperature = body.temperature !== undefined
  const hasTopP = body.top_p !== undefined

  if (!hasPositiveMaxTokens && !shouldUseMaximum && !hasTemperature && !hasTopP) {
    return undefined
  }

  const config = {}
  if (hasPositiveMaxTokens || shouldUseMaximum) {
    config.maxTokens = shouldUseMaximum ? 32000 : rawMaxTokens
  }
  if (hasTemperature) {
    config.temperature = body.temperature
  }
  if (hasTopP) {
    config.topP = body.top_p
  }

  return config
}

function buildPayload(body = {}, account = {}, options = {}) {
  const { descriptor, currentMessage, history, conversationId, continuationId } =
    buildCurrentMessage(body, options)
  const payload = {
    conversationState: {
      agentTaskType: 'vibe',
      chatTriggerType: 'MANUAL',
      conversationId,
      currentMessage,
      history
    }
  }
  const profileArn = resolveProfileArn(account)

  if (profileArn) {
    payload.profileArn = profileArn
  }

  if (continuationId) {
    payload.conversationState.agentContinuationId = continuationId
  }

  const inferenceConfig = buildInferenceConfig(body)
  if (inferenceConfig) {
    payload.inferenceConfig = inferenceConfig
  }

  if (!history.length) {
    delete payload.conversationState.history
  }

  payload.conversationState.currentMessage.userInputMessage.modelId = descriptor.runtimeId

  return payload
}

function countTokens(body) {
  return kiroTokenCounter.countTokensDetailed(body).count
}

module.exports = {
  buildPayload,
  buildModelObjects,
  countTokens,
  listSupportedModelIds,
  normalizeModelId,
  resolveModelDescriptor
}
