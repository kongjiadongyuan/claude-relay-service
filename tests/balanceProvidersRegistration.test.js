describe('registerAllProviders', () => {
  beforeEach(() => {
    jest.resetModules()
  })

  test('registers every balance provider including Kiro', () => {
    const registered = []
    const balanceService = {
      registerProvider: jest.fn((platform, provider) => {
        registered.push({ platform, provider })
      })
    }

    const { registerAllProviders } = require('../src/services/balanceProviders')

    expect(() => registerAllProviders(balanceService)).not.toThrow()
    expect(registered.map((item) => item.platform)).toEqual(
      expect.arrayContaining([
        'claude',
        'claude-console',
        'openai-responses',
        'openai',
        'azure_openai',
        'gemini',
        'gemini-api',
        'bedrock',
        'droid',
        'ccr',
        'kiro'
      ])
    )
  })
})
