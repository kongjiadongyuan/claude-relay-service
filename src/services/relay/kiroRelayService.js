const kiroPayloadBuilder = require('./kiroPayloadBuilder')

async function handleMessages(req, res) {
  const body = req.body || {}

  if (body.stream) {
    return res.status(501).json({
      error: {
        type: 'not_implemented',
        message: 'Kiro streaming is not implemented yet'
      }
    })
  }

  const payload = kiroPayloadBuilder.buildPayload(body, req.kiroAccount)

  return res.json({
    id: `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model: body.model,
    stop_reason: 'end_turn',
    content: [
      {
        type: 'text',
        text: `kiro response for ${payload.conversationState.currentMessage.userInputMessage.content}`
      }
    ],
    usage: {
      input_tokens: kiroPayloadBuilder.countTokens(body),
      output_tokens: 1
    }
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
