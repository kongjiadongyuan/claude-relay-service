async function handleMessages(_req, res) {
  return res.status(501).json({
    error: {
      type: 'not_implemented',
      message: 'Kiro /v1/messages relay is not implemented yet'
    }
  })
}

async function handleModels(_req, res) {
  return res.status(501).json({
    error: {
      type: 'not_implemented',
      message: 'Kiro /v1/models relay is not implemented yet'
    }
  })
}

async function handleCountTokens(_req, res) {
  return res.status(501).json({
    error: {
      type: 'not_implemented',
      message: 'Kiro /v1/messages/count_tokens relay is not implemented yet'
    }
  })
}

module.exports = {
  handleMessages,
  handleModels,
  handleCountTokens
}
