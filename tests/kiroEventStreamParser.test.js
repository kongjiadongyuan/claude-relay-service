const parser = require('../src/services/relay/kiroEventStreamParser')

describe('kiroEventStreamParser', () => {
  test('translates text and tool frames into Anthropic-style SSE events in order', () => {
    const events = parser.parseEvents([
      { type: 'assistantResponseEvent', text: 'hello' },
      { type: 'toolUseEvent', toolUseId: 'toolu_1', name: 'shell', input: '{"cmd":"ls"}', stop: true }
    ])

    expect(events).toEqual([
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
      },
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
            input: { cmd: 'ls' }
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

  test('falls back to empty tool input on malformed tool payloads', () => {
    const events = parser.parseEvents([
      { type: 'toolUseEvent', toolUseId: 'toolu_bad', name: 'shell', input: '{bad json', stop: true }
    ])

    expect(events).toEqual([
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
      },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'tool_use',
            id: 'toolu_bad',
            name: 'shell',
            input: {}
          }
        }
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 }
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' }
      }
    ])
  })
})
