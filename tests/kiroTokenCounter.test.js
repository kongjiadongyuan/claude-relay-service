describe('kiroTokenCounter', () => {
  let jsTiktoken
  let getEncodingSpy
  let kiroTokenCounter

  beforeEach(() => {
    jest.resetModules()
    jest.doMock('js-tiktoken', () => {
      const actual = jest.requireActual('js-tiktoken')
      const wrappedGetEncoding = jest.fn((...args) => actual.getEncoding(...args))

      return {
        ...actual,
        getEncoding: wrappedGetEncoding
      }
    })

    jest.isolateModules(() => {
      jsTiktoken = require('js-tiktoken')
      kiroTokenCounter = require('../src/services/relay/kiroTokenCounter')
    })

    getEncodingSpy = jsTiktoken.getEncoding
    kiroTokenCounter.resetEncoderCacheForTests()
    getEncodingSpy.mockClear()
  })

  test('counts small Claude-style payloads with tokenizer-backed semantic extraction', () => {
    const body = {
      model: 'kiro-claude-sonnet-4-5',
      system: 'You are helpful.',
      tools: [
        {
          name: 'web_search',
          description: 'Search the web.',
          input_schema: {
            type: 'object',
            properties: {
              query: { type: 'string' }
            }
          }
        }
      ],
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

    const expectedSemanticText = [
      'You are helpful.',
      'user',
      'Remember the word ALBATROSS.',
      'assistant',
      'stored',
      'user',
      'What word did I ask you to remember?',
      'web_search',
      'Search the web.',
      '{"type":"object","properties":{"query":{"type":"string"}}}'
    ].join('\n')
    const encoder = jsTiktoken.getEncoding('cl100k_base')

    expect(kiroTokenCounter.countTokensDetailed(body)).toEqual({
      count: Math.floor(encoder.encode(expectedSemanticText).length * 1.1),
      method: 'tokenizer'
    })
  })

  test('falls back to the size estimate for oversized payloads without invoking the tokenizer', () => {
    const text = 'x'.repeat(kiroTokenCounter.MAX_TOKENIZER_PAYLOAD_CHARS + 1024)
    const body = {
      model: 'kiro-claude-sonnet-4-5',
      messages: [{ role: 'user', content: [{ type: 'text', text }] }]
    }
    const expectedCount = Math.max(1, Math.ceil(JSON.stringify(body).length / 4))

    expect(kiroTokenCounter.countTokensDetailed(body)).toEqual({
      count: expectedCount,
      method: 'size_estimate'
    })
    expect(getEncodingSpy).not.toHaveBeenCalled()
  })

  test('counts plain response text with tokenizer-backed output estimation without request inflation', () => {
    const text = 'a '.repeat(40).trim()
    const encoder = jsTiktoken.getEncoding('cl100k_base')

    expect(kiroTokenCounter.countTextTokensDetailed(text, 'kiro-claude-sonnet-4-5')).toEqual({
      count: encoder.encode(text).length,
      method: 'tokenizer'
    })
  })

  test('reuses the cached encoder across repeated count calls', () => {
    const first = {
      model: 'kiro-claude-sonnet-4-5',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    }
    const second = {
      model: 'kiro-claude-sonnet-4-5',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'goodbye' }] }]
    }

    kiroTokenCounter.countTokensDetailed(first)
    kiroTokenCounter.countTokensDetailed(second)

    expect(getEncodingSpy).toHaveBeenCalledTimes(1)
    expect(getEncodingSpy).toHaveBeenCalledWith('cl100k_base')
  })
})
