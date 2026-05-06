const kiroPayloadBuilder = require('../src/services/relay/kiroPayloadBuilder')
const kiroTokenCounter = require('../src/services/relay/kiroTokenCounter')
const kiroWebSearchService = require('../src/services/relay/kiroWebSearchService')

describe('kiroPayloadBuilder', () => {
  beforeEach(() => {
    kiroWebSearchService.resetCachedStateForTests()
  })

  test('exposes the Claude Code compatible Kiro model catalog only', () => {
    const supportedModelIds = kiroPayloadBuilder.listSupportedModelIds()

    expect(supportedModelIds).toEqual([
      'claude-opus-4.7',
      'claude-opus-4.6',
      'claude-sonnet-4.6',
      'claude-opus-4.5',
      'claude-sonnet-4.5',
      'claude-sonnet-4',
      'claude-haiku-4.5'
    ])
  })

  test('surfaces Claude Code style Kiro model metadata in the public model list', () => {
    expect(
      kiroPayloadBuilder.buildModelObjects().find((model) => model.id === 'claude-sonnet-4.6')
    ).toEqual(
      expect.objectContaining({
        id: 'claude-sonnet-4.6',
        object: 'model',
        created: 1739836800,
        created_at: '2025-02-18T00:00:00Z',
        owned_by: 'aws',
        type: 'kiro',
        display_name: 'Claude Sonnet 4.6',
        context_length: 1000000,
        max_completion_tokens: 64000,
        thinking: expect.objectContaining({
          min: 1024,
          max: 32000,
          zero_allowed: true,
          dynamic_allowed: true
        })
      })
    )
  })

  test('keeps chat-only aliases as accepted compatibility inputs', () => {
    expect(kiroPayloadBuilder.resolveModelDescriptor('kiro-claude-sonnet-4-5-chat')).toMatchObject({
      exposedModelId: 'claude-sonnet-4.5',
      runtimeId: 'claude-sonnet-4.5',
      isChatOnly: true
    })
  })

  test('accepts reference-compatible AmazonQ and versioned Claude aliases', () => {
    expect(kiroPayloadBuilder.resolveModelDescriptor('amazonq-claude-opus-4.6')).toMatchObject({
      exposedModelId: 'claude-opus-4.6',
      runtimeId: 'claude-opus-4.6'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('amazonq-claude-sonnet-4.6')).toMatchObject({
      exposedModelId: 'claude-sonnet-4.6',
      runtimeId: 'claude-sonnet-4.6'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('claude-opus-4-6')).toMatchObject({
      exposedModelId: 'claude-opus-4.6',
      runtimeId: 'claude-opus-4.6'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('claude-sonnet-4-6')).toMatchObject({
      exposedModelId: 'claude-sonnet-4.6',
      runtimeId: 'claude-sonnet-4.6'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('kiro-claude-opus-4-7')).toMatchObject({
      exposedModelId: 'claude-opus-4.7',
      runtimeId: 'claude-opus-4.7'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('amazonq-claude-opus-4.7')).toMatchObject({
      exposedModelId: 'claude-opus-4.7',
      runtimeId: 'claude-opus-4.7'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('claude-opus-4-7')).toMatchObject({
      exposedModelId: 'claude-opus-4.7',
      runtimeId: 'claude-opus-4.7'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('amazonq-claude-sonnet-4.5')).toMatchObject({
      exposedModelId: 'claude-sonnet-4.5',
      runtimeId: 'claude-sonnet-4.5'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('claude-sonnet-4-5-20250929')).toMatchObject({
      exposedModelId: 'claude-sonnet-4.5',
      runtimeId: 'claude-sonnet-4.5'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('claude-sonnet-3-7')).toMatchObject({
      runtimeId: 'claude-3-7-sonnet-20250219'
    })
    expect(
      kiroPayloadBuilder.resolveModelDescriptor('kiro-claude-opus-4-5-20251101')
    ).toMatchObject({
      exposedModelId: 'claude-opus-4.5',
      runtimeId: 'claude-opus-4.5'
    })
    expect(
      kiroPayloadBuilder.resolveModelDescriptor('kiro-claude-haiku-4-5-20251001')
    ).toMatchObject({
      exposedModelId: 'claude-haiku-4.5',
      runtimeId: 'claude-haiku-4.5'
    })
  })

  test('maps configured historical aliases and passes unknown Kiro model ids through', () => {
    expect(kiroPayloadBuilder.resolveModelDescriptor('kiro-deepseek-3-2')).toMatchObject({
      exposedModelId: 'deepseek-3.2',
      runtimeId: 'deepseek-3.2'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('kiro-minimax-m2-1')).toMatchObject({
      exposedModelId: 'minimax-m2.1',
      runtimeId: 'minimax-m2.1'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('kiro-qwen3-coder-next')).toMatchObject({
      exposedModelId: 'qwen3-coder-next',
      runtimeId: 'qwen3-coder-next'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('kiro-gpt-4o')).toMatchObject({
      exposedModelId: 'gpt-4o',
      runtimeId: 'gpt-4o'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('kiro-gpt-3-5-turbo')).toMatchObject({
      exposedModelId: 'gpt-3.5-turbo',
      runtimeId: 'gpt-3.5-turbo'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('claude-opus-4.8-preview')).toMatchObject({
      exposedModelId: 'claude-opus-4.8-preview',
      runtimeId: 'claude-opus-4.8-preview'
    })
    expect(kiroPayloadBuilder.resolveModelDescriptor('kiro-claude-opus-4.8-preview')).toMatchObject(
      {
        exposedModelId: 'claude-opus-4.8-preview',
        runtimeId: 'claude-opus-4.8-preview'
      }
    )
  })

  test('builds Kiro payload from Claude-style request', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5',
      max_tokens: 1024,
      system: 'You are helpful.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      tools: [{ name: 'shell', description: 'run shell', input_schema: { type: 'object' } }]
    })

    expect(payload.conversationState.currentMessage.userInputMessage.content).toContain('hello')
    expect(payload.inferenceConfig.maxTokens).toBeDefined()
    expect(payload.conversationState.currentMessage.userInputMessage.modelId).toBe(
      'claude-sonnet-4.5'
    )
  })

  test('passes unmapped model ids through to the Kiro runtime payload', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'claude-opus-4.8-preview',
      messages: [{ role: 'user', content: 'hello' }]
    })

    expect(payload.conversationState.currentMessage.userInputMessage.modelId).toBe(
      'claude-opus-4.8-preview'
    )
  })

  test('concatenates multi-block system and user text without synthetic newlines', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      system: [
        { type: 'text', text: 'Alpha' },
        { type: 'text', text: 'Beta' }
      ],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Hello' },
            { type: 'text', text: 'World' }
          ]
        }
      ]
    })

    const { content } = payload.conversationState.currentMessage.userInputMessage

    expect(content).toContain('AlphaBeta')
    expect(content).toContain('HelloWorld')
    expect(content).not.toContain('Alpha\nBeta')
    expect(content).not.toContain('Hello\nWorld')
  })

  test('fills missing input_schema with empty object properties for Kiro tool compatibility', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      tools: [{ name: 'shell', description: 'run shell' }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    })

    expect(
      payload.conversationState.currentMessage.userInputMessage.userInputMessageContext.tools[0]
        .toolSpecification.inputSchema.json
    ).toEqual({
      type: 'object',
      properties: {}
    })
  })

  test('uses tokenizer-backed token counting for normal Kiro Claude payloads', () => {
    const body = {
      model: 'kiro-claude-sonnet-4-5',
      system: 'You are helpful.',
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'Remember the word ALBATROSS.' }]
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'stored' }]
        },
        {
          role: 'user',
          content: [{ type: 'text', text: 'What word did I ask you to remember?' }]
        }
      ]
    }
    const detailed = kiroTokenCounter.countTokensDetailed(body)
    const sizeEstimate = Math.max(1, Math.ceil(JSON.stringify(body).length / 4))

    expect(detailed.method).toBe('tokenizer')
    expect(kiroPayloadBuilder.countTokens(body)).toBe(detailed.count)
    expect(detailed.count).toBeLessThan(sizeEstimate)
  })

  test('omits inferenceConfig when the request does not specify inference overrides', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    })

    expect(payload).not.toHaveProperty('inferenceConfig')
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

    const { content } = payload.conversationState.currentMessage.userInputMessage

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

    const { content } = payload.conversationState.currentMessage.userInputMessage

    expect(content).toContain('[Context: Current time is ')
    expect(content).toContain('You are helpful.')
    expect(content).toContain('Be concise.')
    expect(content).toContain('hello')
  })

  test('rewrites historical tool turns into plain text when continuing without tools', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-6',
      tools: [],
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'Read the package metadata.' }]
        },
        {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_read_1',
              name: 'Read',
              input: { file_path: '/tmp/package.json' }
            }
          ]
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_read_1',
              content: [{ type: 'text', text: '{"name":"kiro-soak-test","version":"4.5.6"}' }]
            }
          ]
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'I found package name kiro-soak-test and version 4.5.6.' }
          ]
        },
        {
          role: 'user',
          content: [{ type: 'text', text: 'Continue from memory only.' }]
        }
      ]
    })

    const { history } = payload.conversationState

    expect(history[1].assistantResponseMessage).toEqual({
      content: '.'
    })
    expect(history[2].userInputMessage).toEqual(
      expect.objectContaining({
        content: '{"name":"kiro-soak-test","version":"4.5.6"}'
      })
    )
    expect(history.some((entry) => entry.assistantResponseMessage?.toolUses?.length)).toBe(false)
    expect(
      history.some((entry) => entry.userInputMessage?.userInputMessageContext?.toolResults?.length)
    ).toBe(false)
    expect(
      payload.conversationState.currentMessage.userInputMessage.userInputMessageContext
    ).toBeUndefined()
  })

  test('omits empty profileArn because Kiro rejects blank profileArn fields', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    })

    expect(payload).not.toHaveProperty('profileArn')
  })

  test('omits profileArn for builder_id accounts even when one is stored on the account', () => {
    const payload = kiroPayloadBuilder.buildPayload(
      {
        model: 'kiro-claude-sonnet-4-5',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
      },
      {
        authenticationMethod: 'builder_id',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/should-not-send'
      }
    )

    expect(payload).not.toHaveProperty('profileArn')
  })

  test('omits profileArn for imported aws_sso_oidc accounts because upstream rejects it', () => {
    const payload = kiroPayloadBuilder.buildPayload(
      {
        model: 'kiro-claude-sonnet-4-5',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
      },
      {
        authType: 'aws_sso_oidc',
        profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/should-not-send'
      }
    )

    expect(payload).not.toHaveProperty('profileArn')
  })

  test('normalizes history user model ids to Kiro runtime aliases', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-opus-4-5',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first turn' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
        { role: 'user', content: [{ type: 'text', text: 'second turn' }] }
      ]
    })

    expect(payload.conversationState.history).toEqual([
      {
        userInputMessage: expect.objectContaining({
          modelId: 'claude-opus-4.5'
        })
      },
      {
        assistantResponseMessage: expect.any(Object)
      }
    ])
    expect(payload.conversationState.currentMessage.userInputMessage.modelId).toBe(
      'claude-opus-4.5'
    )
  })

  test('injects timestamp context, tool choice hints, and chat-only tool stripping', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5-chat',
      system: 'You are helpful.',
      tool_choice: { type: 'any' },
      tools: [{ name: 'shell', description: 'run shell', input_schema: { type: 'object' } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    })

    const { content } = payload.conversationState.currentMessage.userInputMessage

    expect(content).toContain('[Context: Current time is ')
    expect(content).toContain('You are helpful.')
    expect(content).toContain('You MUST use at least one of the available tools')
    expect(payload.conversationState.currentMessage.userInputMessage.userInputMessageContext).toBe(
      undefined
    )
  })

  test('injects official Kiro thinking tags when reasoning_effort enables reasoning', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5',
      reasoning_effort: 'high',
      system: 'You are helpful.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    })

    const { content } = payload.conversationState.currentMessage.userInputMessage

    expect(content).toContain('<thinking_mode>enabled</thinking_mode>')
    expect(content).toContain('<max_thinking_length>16000</max_thinking_length>')
    expect(content).toContain('--- SYSTEM PROMPT ---')
    expect(content).toContain('--- END SYSTEM PROMPT ---')
  })

  test('injects official Kiro thinking tags when Anthropic-Beta enables interleaved thinking', () => {
    const payload = kiroPayloadBuilder.buildPayload(
      {
        model: 'kiro-claude-sonnet-4-5',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
      },
      {},
      {
        headers: {
          'anthropic-beta': 'oauth-2025-04-20,interleaved-thinking-2025-05-14'
        }
      }
    )

    expect(payload.conversationState.currentMessage.userInputMessage.content).toContain(
      '<thinking_mode>enabled</thinking_mode>'
    )
  })

  test('prefers the cached remote web search description when translating web_search tools', () => {
    kiroWebSearchService.setCachedWebSearchDescriptionForTests(
      'Fetched remote web_search description'
    )

    const payload = kiroPayloadBuilder.buildPayload({
      tools: [
        { name: 'web_search', description: 'client provided', input_schema: { type: 'object' } }
      ],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    })

    expect(
      payload.conversationState.currentMessage.userInputMessage.userInputMessageContext.tools[0]
        .toolSpecification
    ).toEqual(
      expect.objectContaining({
        name: 'remote_web_search',
        description: 'Fetched remote web_search description'
      })
    )
  })

  test('preserves conversation metadata and converts Kiro-incompatible tool and content shapes', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5-agentic',
      tools: [
        {
          name: 'web_search',
          description: '',
          input_schema: { type: 'object' }
        },
        {
          name: 'mcp__server__tool_name_that_is_far_longer_than_sixty_four_characters_total',
          description: 'desc',
          input_schema: { type: 'object' }
        }
      ],
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'previous assistant reply' }]
        },
        {
          role: 'user',
          additional_kwargs: {
            conversationId: 'conv_123',
            continuationId: 'cont_456'
          },
          content: [
            {
              type: 'image',
              source: {
                media_type: 'image/png',
                data: 'ZmFrZQ=='
              }
            },
            {
              type: 'tool_result',
              tool_use_id: 'toolu_missing',
              content: [{ type: 'text', text: 'tool only turn' }]
            }
          ]
        }
      ]
    })

    expect(payload.conversationState.conversationId).toBe('conv_123')
    expect(payload.conversationState.agentContinuationId).toBe('cont_456')
    expect(payload.conversationState.history[0]).toEqual({
      userInputMessage: expect.objectContaining({
        content: '.'
      })
    })
    expect(payload.conversationState.currentMessage.userInputMessage.content).toContain(
      'Tool results provided.'
    )
    expect(payload.conversationState.currentMessage.userInputMessage.images).toEqual([
      {
        format: 'png',
        source: { bytes: 'ZmFrZQ==' }
      }
    ])
    expect(
      payload.conversationState.currentMessage.userInputMessage.userInputMessageContext?.toolResults
    ).toBeUndefined()
    expect(
      payload.conversationState.currentMessage.userInputMessage.userInputMessageContext?.tools
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolSpecification: expect.objectContaining({
            name: 'remote_web_search',
            description:
              "WebSearch looks up information outside the model's training data. Supports multiple queries to gather comprehensive information."
          })
        }),
        expect.objectContaining({
          toolSpecification: expect.objectContaining({
            name: 'mcp__tool_name_that_is_far_longer_than_sixty_four_characters_tot'
          })
        })
      ])
    )
    expect(
      payload.conversationState.currentMessage.userInputMessage.userInputMessageContext.tools[1]
        .toolSpecification.name.length
    ).toBeLessThanOrEqual(64)
  })

  test('prefers the latest conversation metadata when multiple turns carry continuation state', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5',
      messages: [
        {
          role: 'user',
          additional_kwargs: {
            conversationId: 'conv_old',
            continuationId: 'cont_old'
          },
          content: [{ type: 'text', text: 'first turn' }]
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'assistant reply' }]
        },
        {
          role: 'user',
          additional_kwargs: {
            conversationId: 'conv_new',
            continuationId: 'cont_new'
          },
          content: [{ type: 'text', text: 'latest turn' }]
        }
      ]
    })

    expect(payload.conversationState.conversationId).toBe('conv_new')
    expect(payload.conversationState.agentContinuationId).toBe('cont_new')
  })

  test('merges adjacent same-role messages before constructing Kiro history', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first user turn' }] },
        { role: 'user', content: [{ type: 'text', text: 'second user turn' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'assistant reply one' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'assistant reply two' }] },
        { role: 'user', content: [{ type: 'text', text: 'latest user turn' }] }
      ]
    })

    expect(payload.conversationState.history).toEqual([
      {
        userInputMessage: expect.objectContaining({
          content: 'first user turn\nsecond user turn'
        })
      },
      {
        assistantResponseMessage: expect.objectContaining({
          content: 'assistant reply one\nassistant reply two'
        })
      }
    ])
    expect(payload.conversationState.currentMessage.userInputMessage.content).toContain(
      'latest user turn'
    )
  })

  test('fills tool-only assistant history entries with neutral fallback content', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5-agentic',
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'Read the file' }]
        },
        {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_123',
              name: 'Read',
              input: { file_path: '/tmp/demo.txt' }
            }
          ]
        },
        {
          role: 'user',
          content: [{ type: 'text', text: 'What did it say?' }]
        }
      ]
    })

    expect(payload.conversationState.history[1]).toEqual({
      assistantResponseMessage: {
        content: '.',
        toolUses: [
          {
            toolUseId: 'toolu_123',
            name: 'Read',
            input: { file_path: '/tmp/demo.txt' }
          }
        ]
      }
    })
  })

  test('injects the reference chunked-write protocol for agentic models', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5-agentic',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Create a large file' }] }]
    })

    const systemPrompt = payload.conversationState.currentMessage.userInputMessage.content

    expect(systemPrompt).toContain('# CRITICAL: CHUNKED WRITE PROTOCOL (MANDATORY)')
    expect(systemPrompt).toContain('MAXIMUM 350 LINES')
    expect(systemPrompt).toContain('RECOMMENDED 300 LINES')
    expect(systemPrompt).toContain('Multiple small operations > one large operation')
  })

  test('formats the injected timestamp like the reference translator before the agentic protocol', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-04-21T11:17:18Z'))

    try {
      const payload = kiroPayloadBuilder.buildPayload({
        model: 'kiro-claude-sonnet-4-5-agentic',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Create a large file' }] }]
      })

      const lines = payload.conversationState.currentMessage.userInputMessage.content.split('\n')

      expect(lines[1]).toMatch(
        /^\[Context: Current time is \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [A-Za-z0-9+:-]+\]$/
      )
      expect(lines[2]).toBe('')
      expect(lines[3]).toBe('# CRITICAL: CHUNKED WRITE PROTOCOL (MANDATORY)')
    } finally {
      jest.useRealTimers()
    }
  })

  test('truncates overly long tool descriptions to the Kiro translator limit', () => {
    const payload = kiroPayloadBuilder.buildPayload({
      model: 'kiro-claude-sonnet-4-5-agentic',
      tools: [
        {
          name: 'very_long_tool',
          description: 'x'.repeat(11000),
          input_schema: { type: 'object' }
        }
      ],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    })

    const {
      toolSpecification: { description }
    } = payload.conversationState.currentMessage.userInputMessage.userInputMessageContext.tools[0]

    expect(description.endsWith('... (description truncated)')).toBe(true)
    expect(Buffer.byteLength(description, 'utf8')).toBeLessThanOrEqual(10237)
  })
})
