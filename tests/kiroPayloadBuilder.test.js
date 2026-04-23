const kiroPayloadBuilder = require('../src/services/relay/kiroPayloadBuilder')

describe('kiroPayloadBuilder', () => {
  test('builds Kiro payload from Claude-style request', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5',
      system: 'You are helpful.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      tools: [{ name: 'shell', description: 'run shell', input_schema: { type: 'object' } }]
    })

    expect(payload.conversationState.currentMessage.userInputMessage.content).toContain('hello')
    expect(payload.inferenceConfig.maxTokens).toBeDefined()
    expect(payload.profileArn).toBeDefined()
  })

  test('uses only the latest user turn text for the outgoing prompt', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      system: 'You are helpful.',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first user turn' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'assistant reply' }] },
        { role: 'user', content: [{ type: 'text', text: 'latest user turn' }] }
      ]
    })

    const content = payload.conversationState.currentMessage.userInputMessage.content

    expect(content).toContain('latest user turn')
    expect(content).not.toContain('first user turn')
    expect(content).not.toContain('assistant reply')
  })

  test('supports array-form system text blocks', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      system: [
        { type: 'text', text: 'You are helpful.' },
        { type: 'text', text: 'Be concise.' }
      ],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    })

    expect(payload.conversationState.currentMessage.userInputMessage.content).toBe(
      'You are helpful.\nBe concise.\nhello'
    )
  })
})
