const kiroRelayService = require('../src/services/relay/kiroRelayService')

function createStreamRes() {
  return {
    setHeader: jest.fn(),
    write: jest.fn(),
    end: jest.fn(),
    json: jest.fn()
  }
}

describe('kiroRelayService', () => {
  test('returns a placeholder non-streaming message response', async () => {
    const req = {
      body: {
        model: 'kiro-claude-sonnet-4-5',
        system: 'You are helpful.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
      },
      kiroAccount: {
        profileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/test'
      }
    }
    const res = { json: jest.fn() }

    await kiroRelayService.handleMessages(req, res)

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'message',
        role: 'assistant',
        content: []
      })
    )
  })

  test('returns approximate count_tokens response', async () => {
    const req = { body: { model: 'kiro-claude-sonnet-4-5', messages: [] } }
    const res = { json: jest.fn() }

    await kiroRelayService.countTokens(req, res)

    expect(res.json).toHaveBeenCalledWith({ count: expect.any(Number), approximate: true })
  })

  test('writes Anthropic-style SSE events and headers for streaming requests', async () => {
    const req = {
      body: {
        model: 'kiro-claude-sonnet-4-5',
        stream: true,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
        simulatedKiroFrames: [{ type: 'assistantResponseEvent', text: 'hello' }]
      }
    }
    const res = createStreamRes()

    await kiroRelayService.handleMessages(req, res)

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream')
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache')
    expect(res.setHeader).toHaveBeenCalledWith('Connection', 'keep-alive')
    expect(res.write.mock.calls).toEqual([
      ['event: message_start\n'],
      ['data: {"type":"message_start","message":{"type":"message","role":"assistant","content":[]}}\n\n'],
      ['event: content_block_start\n'],
      ['data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n'],
      ['event: content_block_delta\n'],
      ['data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n'],
      ['event: content_block_stop\n'],
      ['data: {"type":"content_block_stop","index":0}\n\n'],
      ['event: message_stop\n'],
      ['data: {"type":"message_stop"}\n\n']
    ])
    expect(res.end).toHaveBeenCalled()
    expect(res.json).not.toHaveBeenCalled()
  })

  test('keeps web_search interception on the streaming SSE path', async () => {
    const req = {
      body: {
        model: 'kiro-claude-sonnet-4-5',
        stream: true,
        tools: [{ name: 'web_search', description: 'search', input_schema: { type: 'object' } }]
      }
    }
    const res = createStreamRes()

    await kiroRelayService.handleMessages(req, res)

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream')
    expect(res.write.mock.calls).toEqual([
      ['event: message_start\n'],
      ['data: {"type":"message_start","message":{"type":"message","role":"assistant","content":[]}}\n\n'],
      ['event: content_block_start\n'],
      ['data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_web_search","name":"web_search","input":{}}}\n\n'],
      ['event: content_block_stop\n'],
      ['data: {"type":"content_block_stop","index":0}\n\n'],
      ['event: message_stop\n'],
      ['data: {"type":"message_stop"}\n\n']
    ])
    expect(res.end).toHaveBeenCalled()
    expect(res.json).not.toHaveBeenCalled()
  })

  test('returns approximate count_tokens response when body is missing', async () => {
    const req = {}
    const res = { json: jest.fn() }

    await kiroRelayService.countTokens(req, res)

    expect(res.json).toHaveBeenCalledWith({ count: expect.any(Number), approximate: true })
  })
})
