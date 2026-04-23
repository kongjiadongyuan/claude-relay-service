async function maybeHandle(req) {
  const body = req.body || {}
  const tools = body.tools || []
  const isSingleWebSearch = tools.length === 1 && tools[0].name === 'web_search'

  if (!isSingleWebSearch) {
    return { intercepted: false }
  }

  return {
    intercepted: true,
    rounds: 0,
    indicatorBlocks: [{ type: 'server_tool_use', name: 'web_search' }]
  }
}

module.exports = {
  maybeHandle
}
