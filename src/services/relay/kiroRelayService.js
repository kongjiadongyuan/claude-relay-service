const kiroPayloadBuilder = require('./kiroPayloadBuilder')
const kiroEventStreamParser = require('./kiroEventStreamParser')
const kiroWebSearchService = require('./kiroWebSearchService')

function buildWebSearchFrames(webSearch) {
  const indicator = Array.isArray(webSearch?.indicatorBlocks) ? webSearch.indicatorBlocks[0] : null
  const name = indicator?.name || 'web_search'

  return [
    {
      type: 'toolUseEvent',
      toolUseId: 'toolu_web_search',
      name,
      input: {},
      stop: true
    }
  ]
}

function writeSseEvents(res, chunks) {
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')

  for (const chunk of chunks) {
    res.write(`event: ${chunk.event}\n`)
    res.write(`data: ${JSON.stringify(chunk.data)}\n\n`)
  }

  return res.end()
}

async function handleMessages(req, res) {
  const body = req.body || {}
  const webSearch = await kiroWebSearchService.maybeHandle(req)

  if (body.stream) {
    const frames = webSearch.intercepted
      ? buildWebSearchFrames(webSearch)
      : Array.isArray(body.simulatedKiroFrames)
        ? body.simulatedKiroFrames
        : []

    return writeSseEvents(res, kiroEventStreamParser.parseEvents(frames))
  }

  if (webSearch.intercepted) {
    return res.json({
      id: `msg_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      stop_reason: 'tool_use',
      content: webSearch.indicatorBlocks
    })
  }

  return res.json({
    id: `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    content: []
  })
}

async function countTokens(req, res) {
  return res.json({
    count: kiroPayloadBuilder.countTokens(req?.body),
    approximate: true
  })
}

async function listModels(_req, res) {
  return res.json({ data: [] })
}

module.exports = {
  handleMessages,
  countTokens,
  listModels,
  handleModels: listModels,
  handleCountTokens: countTokens
}
