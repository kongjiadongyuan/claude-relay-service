const axios = require('axios')
const crypto = require('crypto')

const kiroRuntimeClient = require('../account/kiroRuntimeClient')
const ProxyHelper = require('../../utils/proxyHelper')

const SEARCH_QUERY_PREFIX = 'Perform a web search for the query: '
const REMOTE_WEB_SEARCH_DESCRIPTION =
  "WebSearch looks up information outside the model's training data. Supports multiple queries to gather comprehensive information."
const MCP_MAX_RETRIES = 2
const RETRYABLE_MCP_STATUS_CODES = new Set([502, 503, 504])

const MINIMAL_WEB_SEARCH_TOOL = {
  name: 'web_search',
  description:
    'Search the web for information. Use this when the previous search results are insufficient or when you need additional information on a different aspect of the query. Provide a refined or different search query.',
  input_schema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'The search query to execute'
      }
    },
    required: ['query'],
    additionalProperties: false
  }
}

let cachedWebSearchDescription = ''
let pendingToolDescriptionPromise = null

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value || {}))
}

function isWebSearchTool(tool = {}) {
  const name = trimString(tool.name).toLowerCase()
  const type = trimString(tool.type).toLowerCase()
  return (
    name === 'web_search' ||
    type === 'web_search' ||
    type === 'web_search_20250305' ||
    type.startsWith('web_search')
  )
}

function hasSingleWebSearchTool(body = {}) {
  const tools = Array.isArray(body.tools) ? body.tools : []
  return tools.length === 1 && isWebSearchTool(tools[0])
}

function extractMessageText(message = {}) {
  const { content } = message

  if (typeof content === 'string') {
    return content.trim()
  }

  if (!Array.isArray(content)) {
    return ''
  }

  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join('\n')
}

function extractSearchQuery(body = {}) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const firstUser = messages.find((message) => message?.role === 'user') || messages[0] || {}
  let text = extractMessageText(firstUser)

  if (text.startsWith(SEARCH_QUERY_PREFIX)) {
    text = text.slice(SEARCH_QUERY_PREFIX.length)
  }

  return text.trim()
}

async function maybeHandle(req) {
  const body = req?.body || {}

  if (!hasSingleWebSearchTool(body)) {
    return { intercepted: false }
  }

  return {
    intercepted: true,
    query: extractSearchQuery(body)
  }
}

function getCachedWebSearchDescription() {
  return cachedWebSearchDescription || ''
}

function setCachedWebSearchDescription(description) {
  cachedWebSearchDescription = trimString(description)
  return cachedWebSearchDescription
}

function resetCachedStateForTests() {
  cachedWebSearchDescription = ''
  pendingToolDescriptionPromise = null
}

function replaceWebSearchToolDescription(body = {}) {
  const nextBody = cloneJson(body)
  const tools = Array.isArray(nextBody.tools) ? nextBody.tools : []

  nextBody.tools = tools.map((tool) =>
    isWebSearchTool(tool) ? cloneJson(MINIMAL_WEB_SEARCH_TOOL) : tool
  )
  return nextBody
}

function formatSearchGuidance(now = new Date()) {
  const date = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }).format(now)
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(now)

  return `<search_guidance>
Current date: ${date} (${weekday})

IMPORTANT: Evaluate the search results above carefully. If the results are:
- Mostly spam, SEO junk, or unrelated websites
- Missing actual information about the query topic
- Outdated or not matching the requested time frame

Then you MUST use the web_search tool again with a refined query. Try:
- Rephrasing in English for better coverage
- Using more specific keywords
- Adding date context

Do NOT apologize for bad results without first attempting a re-search.
</search_guidance>`
}

function formatToolResultText(results) {
  if (!Array.isArray(results?.results) || results.results.length === 0) {
    return 'No search results found.'
  }

  return `Found ${results.results.length} search result(s):

${JSON.stringify(results.results, null, 2)}`
}

function injectToolResults(body = {}, { toolUseId, query, results, now = new Date() } = {}) {
  const nextBody = cloneJson(body)
  const messages = Array.isArray(nextBody.messages) ? nextBody.messages : []

  messages.push({
    role: 'assistant',
    content: [
      {
        type: 'tool_use',
        id: toolUseId,
        name: 'web_search',
        input: { query }
      }
    ]
  })
  messages.push({
    role: 'user',
    content: [
      {
        type: 'tool_result',
        tool_use_id: toolUseId,
        content: formatToolResultText(results)
      },
      {
        type: 'text',
        text: formatSearchGuidance(now)
      }
    ]
  })

  nextBody.messages = messages
  return nextBody
}

function toSearchResultBlocks(results) {
  const items = Array.isArray(results?.results) ? results.results : []
  return items.map((result) => ({
    type: 'web_search_result',
    title: trimString(result.title),
    url: trimString(result.url),
    encrypted_content: trimString(result.snippet),
    page_age: null
  }))
}

function buildIndicatorBlocks({ toolUseId, query, results } = {}) {
  return [
    {
      type: 'server_tool_use',
      id: toolUseId,
      name: 'web_search',
      input: { query }
    },
    {
      type: 'web_search_tool_result',
      tool_use_id: toolUseId,
      content: toSearchResultBlocks(results)
    }
  ]
}

function injectSearchIndicatorsInResponse(response = {}, indicators = []) {
  if (!Array.isArray(indicators) || indicators.length === 0) {
    return response
  }

  const nextResponse = cloneJson(response)
  const existingContent = Array.isArray(nextResponse.content) ? nextResponse.content : []
  const prefix = indicators.flatMap((indicator) => buildIndicatorBlocks(indicator))
  nextResponse.content = [...prefix, ...existingContent]
  return nextResponse
}

function buildMcpEndpoint(account = {}) {
  return `${kiroRuntimeClient.getKiroApiEndpoint({
    profileArn: account.profileArn,
    apiRegion: account.apiRegion
  })}/mcp`
}

function buildMcpHeaders(account = {}) {
  return {
    ...kiroRuntimeClient.buildStreamingHeaders({
      accessToken: account.accessToken,
      clientId: account.clientId,
      refreshToken: account.refreshToken,
      accountId: account.id,
      invocationId: crypto.randomUUID(),
      attributes: account.attributes,
      attrs: account.attrs
    }),
    Accept: '*/*',
    'Content-Type': 'application/json',
    'x-amzn-kiro-agent-mode': 'vibe',
    'x-amzn-codewhisperer-optout': 'true',
    'amz-sdk-request': 'attempt=1; max=3',
    ...kiroRuntimeClient.resolveCustomHeaders({
      attributes: account.attributes,
      attrs: account.attrs
    })
  }
}

function buildMcpAxiosConfig(account = {}) {
  const proxyAgent = account?.proxy ? ProxyHelper.createProxyAgent(account.proxy) : null
  const config = {
    headers: buildMcpHeaders(account),
    responseType: 'json',
    timeout: 30000,
    validateStatus: () => true
  }

  if (proxyAgent) {
    config.httpAgent = proxyAgent
    config.httpsAgent = proxyAgent
    config.proxy = false
  }

  return config
}

function generateToolUseId() {
  return `srvtoolu_${crypto.randomUUID().replace(/-/g, '').slice(0, 32)}`
}

function buildMcpRequest(query) {
  return {
    method: 'tools/call',
    id: `web_search_tooluse_${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`,
    jsonrpc: '2.0',
    params: {
      name: 'web_search',
      arguments: {
        query,
        _meta: {
          _isValid: true,
          _activePath: ['query'],
          _completedPaths: [['query']]
        }
      }
    }
  }
}

function buildToolsListRequest() {
  return {
    method: 'tools/list',
    id: 'tools_list',
    jsonrpc: '2.0'
  }
}

function extractToolDescription(data) {
  const tools = Array.isArray(data?.result?.tools) ? data.result.tools : []
  const tool = tools.find((candidate) => trimString(candidate?.name) === 'web_search')
  return trimString(tool?.description)
}

function parseSearchResults(data) {
  const content = Array.isArray(data?.result?.content) ? data.result.content[0] : null
  const text = trimString(content?.text)
  if (!text) {
    return null
  }

  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function callMcpApi(account = {}, request, options = {}) {
  const { axiosClient = axios, sleep = defaultSleep, maxRetries = MCP_MAX_RETRIES } = options

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const response = await axiosClient.post(
      buildMcpEndpoint(account),
      request,
      buildMcpAxiosConfig(account)
    )

    if (response.status >= 200 && response.status < 300) {
      if (response.data?.error) {
        const message = trimString(response.data.error.message) || 'Unknown MCP error'
        throw new Error(message)
      }

      return response.data
    }

    if (RETRYABLE_MCP_STATUS_CODES.has(response.status) && attempt < maxRetries) {
      const backoffMs = Math.min(2000 * 2 ** attempt, 10000)
      await sleep(backoffMs)
      continue
    }

    throw new Error(`MCP API returned status ${response.status}`)
  }

  throw new Error('MCP API retry budget exhausted')
}

async function fetchToolDescription(account = {}, options = {}) {
  try {
    const response = await callMcpApi(account, buildToolsListRequest(), {
      ...options,
      maxRetries: 0
    })
    const description = extractToolDescription(response)
    if (description) {
      setCachedWebSearchDescription(description)
    }
  } catch (_) {
    // Tool description fetch is best-effort.
  }

  return getCachedWebSearchDescription()
}

async function ensureToolDescription(account = {}, options = {}) {
  if (getCachedWebSearchDescription()) {
    return getCachedWebSearchDescription()
  }

  if (!pendingToolDescriptionPromise) {
    pendingToolDescriptionPromise = fetchToolDescription(account, options).finally(() => {
      pendingToolDescriptionPromise = null
    })
  }

  await pendingToolDescriptionPromise
  return getCachedWebSearchDescription()
}

async function search(account = {}, query, options = {}) {
  await ensureToolDescription(account, options)
  const toolUseId = generateToolUseId()
  const response = await callMcpApi(account, buildMcpRequest(query), options)
  return {
    toolUseId,
    results: parseSearchResults(response)
  }
}

module.exports = {
  REMOTE_WEB_SEARCH_DESCRIPTION,
  buildIndicatorBlocks,
  buildMcpEndpoint,
  extractSearchQuery,
  getCachedWebSearchDescription,
  injectSearchIndicatorsInResponse,
  injectToolResults,
  maybeHandle,
  parseSearchResults,
  replaceWebSearchToolDescription,
  resetCachedStateForTests,
  search,
  setCachedWebSearchDescription,
  setCachedWebSearchDescriptionForTests: setCachedWebSearchDescription
}
