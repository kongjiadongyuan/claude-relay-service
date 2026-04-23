const kiroRelayService = require('../src/services/relay/kiroRelayService')

describe('kiroRelayService', () => {
  test('returns a non-streaming message response', async () => {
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
        model: 'kiro-claude-sonnet-4-5',
        stop_reason: 'end_turn',
        content: [
          expect.objectContaining({
            type: 'text',
            text: expect.stringContaining('hello')
          })
        ],
        usage: expect.objectContaining({
          input_tokens: expect.any(Number),
          output_tokens: 1
        })
      })
    )
  })

  test('returns approximate count_tokens response', async () => {
    const req = { body: { model: 'kiro-claude-sonnet-4-5', messages: [] } }
    const res = { json: jest.fn() }

    await kiroRelayService.countTokens(req, res)

    expect(res.json).toHaveBeenCalledWith({ count: expect.any(Number), approximate: true })
  })

  test('returns structured 501 for streaming requests', async () => {
    const req = {
      body: {
        model: 'kiro-claude-sonnet-4-5',
        stream: true,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
      }
    }
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    }

    await kiroRelayService.handleMessages(req, res)

    expect(res.status).toHaveBeenCalledWith(501)
    expect(res.json).toHaveBeenCalledWith({
      error: {
        type: 'not_implemented',
        message: 'Kiro streaming is not implemented yet'
      }
    })
  })

  test('returns approximate count_tokens response when body is missing', async () => {
    const req = {}
    const res = { json: jest.fn() }

    await kiroRelayService.countTokens(req, res)

    expect(res.json).toHaveBeenCalledWith({ count: expect.any(Number), approximate: true })
  })
})
