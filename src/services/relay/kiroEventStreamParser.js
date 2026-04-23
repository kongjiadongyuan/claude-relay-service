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
      return {}
    }
  }

  return {}
}

function parseEvents(frames) {
  const output = [
    {
      event: 'message_start',
      data: {
        type: 'message_start',
        message: {
          type: 'message',
          role: 'assistant',
          content: []
        }
      }
    }
  ]

  let index = 0

  for (const frame of frames) {
    if (frame.type === 'assistantResponseEvent') {
      output.push({
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index,
          content_block: { type: 'text', text: '' }
        }
      })
      output.push({
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index,
          delta: { type: 'text_delta', text: frame.text || '' }
        }
      })
      output.push({
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index }
      })
      index += 1
      continue
    }

    if (frame.type === 'toolUseEvent' && frame.stop) {
      output.push({
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index,
          content_block: {
            type: 'tool_use',
            id: frame.toolUseId,
            name: frame.name,
            input: normalizeToolInput(frame.input)
          }
        }
      })
      output.push({
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index }
      })
      index += 1
    }
  }

  output.push({ event: 'message_stop', data: { type: 'message_stop' } })
  return output
}

module.exports = {
  parseEvents
}
