function extractTextContent(content) {
  if (Array.isArray(content)) {
    return content
      .filter((part) => part?.type === 'text')
      .map((part) => part.text)
      .join('\n')
  }

  if (typeof content === 'string') {
    return content
  }

  return ''
}

function extractSystemText(system) {
  if (typeof system === 'string') {
    return system
  }

  return extractTextContent(system)
}

function buildPayload(body = {}, account = {}) {
  const latestUserMessage = [...(body.messages || [])].reverse().find((message) => message?.role === 'user')
  const userText = extractTextContent(latestUserMessage?.content)
  const systemText = extractSystemText(body.system)

  return {
    profileArn: account.profileArn || '',
    inferenceConfig: {
      maxTokens: body.max_tokens > 0 ? body.max_tokens : 32000,
      temperature: body.temperature,
      topP: body.top_p
    },
    conversationState: {
      agentTaskType: 'vibe',
      chatTriggerType: 'MANUAL',
      currentMessage: {
        userInputMessage: {
          content: `${systemText}\n${userText}`.trim()
        }
      }
    }
  }
}

function countTokens(body) {
  const serialized = JSON.stringify(body || {})
  return Math.max(1, Math.ceil(serialized.length / 4))
}

module.exports = {
  buildPayload,
  countTokens
}
