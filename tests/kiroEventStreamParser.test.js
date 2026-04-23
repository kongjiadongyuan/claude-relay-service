const parser = require('../src/services/relay/kiroEventStreamParser')
const kiroPayloadBuilder = require('../src/services/relay/kiroPayloadBuilder')
const kiroTokenCounter = require('../src/services/relay/kiroTokenCounter')

describe('kiroEventStreamParser', () => {
  test('translates text and tool frames into Anthropic-style SSE events in order', () => {
    const events = parser.parseEvents([
      { type: 'assistantResponseEvent', text: 'hello' },
      {
        type: 'toolUseEvent',
        toolUseId: 'toolu_1',
        name: 'shell',
        input: '{"cmd":"ls"}',
        stop: true
      }
    ])

    expect(events).toEqual([
      expect.objectContaining({
        event: 'message_start',
        data: expect.objectContaining({
          type: 'message_start',
          message: expect.objectContaining({
            id: expect.stringMatching(/^msg_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-$/),
            type: 'message',
            role: 'assistant',
            content: [],
            model: expect.any(String),
            stop_reason: null,
            stop_sequence: null,
            usage: expect.objectContaining({
              input_tokens: expect.any(Number),
              output_tokens: 0
            })
          })
        })
      }),
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' }
        }
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'hello' }
        }
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 }
      },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 1,
          content_block: {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'shell',
            input: {}
          }
        }
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 1,
          delta: {
            type: 'input_json_delta',
            partial_json: '{"cmd":"ls"}'
          }
        }
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 1 }
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' }
      }
    ])
  })

  test('suppresses truncated tool payloads instead of forwarding empty tool_use input', () => {
    const events = parser.parseEvents([
      {
        type: 'toolUseEvent',
        toolUseId: 'toolu_bad',
        name: 'shell',
        input: '{bad json',
        stop: true
      }
    ])

    expect(events).toEqual([
      expect.objectContaining({
        event: 'message_start',
        data: expect.objectContaining({
          type: 'message_start',
          message: expect.objectContaining({
            id: expect.stringMatching(/^msg_/),
            type: 'message',
            role: 'assistant',
            content: [],
            model: expect.any(String),
            stop_reason: null,
            stop_sequence: null,
            usage: expect.objectContaining({
              input_tokens: expect.any(Number),
              output_tokens: 0
            })
          })
        })
      }),
      {
        event: 'message_stop',
        data: { type: 'message_stop' }
      }
    ])
  })

  test('deduplicates repeated toolUseEvent ids like the reference translator', () => {
    const summary = parser.summarizeFrames([
      {
        type: 'toolUseEvent',
        toolUseId: 'toolu_dup_1',
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' },
        stop: true
      },
      {
        type: 'toolUseEvent',
        toolUseId: 'toolu_dup_1',
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' },
        stop: true
      }
    ])

    expect(summary.blocks).toEqual([
      {
        type: 'tool_use',
        id: 'toolu_dup_1',
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' }
      }
    ])
  })

  test('extracts embedded tool calls from assistant text like the reference translator', () => {
    const summary = parser.summarizeFrames([
      {
        type: 'assistantResponseEvent',
        text: 'I will inspect it.\n[Called Read with args: {"file_path":"/tmp/demo.txt"}]'
      }
    ])

    expect(summary.blocks).toEqual([
      {
        type: 'text',
        text: 'I will inspect it.\n'
      },
      expect.objectContaining({
        type: 'tool_use',
        id: expect.stringMatching(/^toolu_/),
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' }
      })
    ])
    expect(summary.stopReason).toBe('tool_use')
  })

  test('deduplicates tool uses with different ids but identical name and input', () => {
    const summary = parser.summarizeFrames([
      {
        type: 'toolUseEvent',
        toolUseId: 'toolu_dup_a',
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' },
        stop: true
      },
      {
        type: 'toolUseEvent',
        toolUseId: 'toolu_dup_b',
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' },
        stop: true
      }
    ])

    expect(summary.blocks).toEqual([
      {
        type: 'tool_use',
        id: 'toolu_dup_a',
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' }
      }
    ])
  })

  test('tracks reasoning, metering, followup filtering, and hybrid usage fallbacks', () => {
    const summary = parser.summarizeFrames(
      [
        { type: 'reasoningContentEvent', text: 'hidden chain of thought' },
        { type: 'followupPromptEvent', prompt: 'ignored suggestion' },
        {
          type: 'messageMetadataEvent',
          messageMetadataEvent: {
            tokenUsage: {
              uncachedInputTokens: 11,
              cacheReadInputTokens: 5
            }
          }
        },
        { type: 'meteringEvent', meteringEvent: { usage: 1.25, unit: 'credits' } },
        { type: 'assistantResponseEvent', text: 'visible answer' }
      ],
      { requestBody: { model: 'kiro-claude-sonnet-4-5' } }
    )

    expect(summary.blocks).toEqual([
      { type: 'thinking', thinking: 'hidden chain of thought' },
      { type: 'text', text: 'visible answer' }
    ])
    expect(summary.usage).toEqual(
      expect.objectContaining({
        input_tokens: 16,
        output_tokens: expect.any(Number)
      })
    )
    expect(summary.usageSource).toBe('upstream_hybrid')
    expect(summary.metering).toEqual({
      usage: 1.25,
      unit: 'credits'
    })
  })

  test('parses assistantResponseEvent thinking tags into thinking blocks instead of visible text', () => {
    const summary = parser.summarizeFrames([
      { type: 'assistantResponseEvent', text: 'Before <thinking>hidden' },
      { type: 'assistantResponseEvent', text: ' thought</thinking> after' },
      {
        type: 'toolUseEvent',
        toolUseId: 'toolu_read_1',
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' },
        stop: true
      }
    ])

    expect(summary.blocks).toEqual([
      { type: 'text', text: 'Before ' },
      { type: 'thinking', thinking: 'hidden' },
      { type: 'thinking', thinking: ' thought' },
      { type: 'text', text: ' after' },
      {
        type: 'tool_use',
        id: 'toolu_read_1',
        name: 'Read',
        input: { file_path: '/tmp/demo.txt' }
      }
    ])
  })

  test('retains response conversation metadata from upstream frames when present', () => {
    const summary = parser.summarizeFrames([
      {
        type: 'conversationStateEvent',
        conversationStateEvent: {
          conversationId: 'conv_resp_1',
          agentContinuationId: 'cont_resp_1'
        }
      },
      { type: 'assistantResponseEvent', text: 'hello again' }
    ])

    expect(summary.responseConversationState).toEqual({
      conversationId: 'conv_resp_1',
      continuationId: 'cont_resp_1'
    })
  })

  test('prefers tokenizer-backed request input counts over context usage percentages for public usage', () => {
    const requestBody = {
      model: 'claude-sonnet-4-6',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'read package.json once' }] }]
    }

    const summary = parser.summarizeFrames(
      [
        {
          type: 'messageMetadataEvent',
          messageMetadataEvent: {
            tokenUsage: {
              outputTokens: 7,
              totalTokens: 70007,
              contextUsagePercentage: 35
            }
          }
        },
        { type: 'assistantResponseEvent', text: 'ok' }
      ],
      { requestBody }
    )

    expect(summary.usage.input_tokens).toBe(kiroPayloadBuilder.countTokens(requestBody))
    expect(summary.usage.output_tokens).toBe(7)
    expect(summary.usageSource).toBe('upstream_hybrid')
    expect(summary.contextUsagePercentage).toBe(35)
  })

  test('uses tokenizer-backed local output counts when upstream omits output token usage', () => {
    const requestBody = {
      model: 'kiro-claude-sonnet-4-5',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'count the reply carefully' }] }]
    }
    const text = 'a '.repeat(40).trim()

    const summary = parser.summarizeFrames([{ type: 'assistantResponseEvent', text }], {
      requestBody
    })

    expect(summary.usage.input_tokens).toBe(kiroPayloadBuilder.countTokens(requestBody))
    expect(summary.usage.output_tokens).toBe(
      kiroTokenCounter.countTextTokensDetailed(text, requestBody.model).count
    )
    expect(summary.usage.output_tokens).toBeGreaterThan(Math.ceil(text.length / 4))
    expect(summary.usageSource).toBe('local_estimate')
  })

  test('creates reference-compatible message_start envelopes with model and usage metadata', () => {
    const requestBody = {
      model: 'claude-sonnet-4-6',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello from parser test' }] }]
    }

    const event = parser.createMessageStartEvent({ requestBody })

    expect(event).toEqual({
      event: 'message_start',
      data: {
        type: 'message_start',
        message: expect.objectContaining({
          id: expect.stringMatching(/^msg_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-$/),
          type: 'message',
          role: 'assistant',
          content: [],
          model: 'claude-sonnet-4-6',
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: expect.any(Number),
            output_tokens: 0
          }
        })
      }
    })
    expect(event.data.message.usage.input_tokens).toBeGreaterThan(0)
  })
})
