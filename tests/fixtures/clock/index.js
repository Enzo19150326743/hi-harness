export default {
  manifest: {
    id: 'test-clock',
    version: '1.2.3',
    contractVersion: 1,
    kind: 'extension',
    implementation: 'experimental',
    name: '测试时钟',
    description: '同步 Runtime 时间，确认当前账号和助手。',
    localization: {
      defaultLocale: 'zh-CN',
      translations: {
        en: {
          name: 'Test clock',
          description: 'Sync Runtime time and check the current account and assistant.',
        },
      },
    },
    capabilities: ['tools:register', 'http:register'],
  },
  async create(ctx) {
    ctx.http.register({
      method: 'GET',
      path: '/status',
      async handle() {
        return { body: { ...ctx.request.scope, now: Date.now() } };
      },
    });
    ctx.tools.register(
      { name: 'the_time', description: 'Read fixture time', inputSchema: { type: 'object' } },
      async (call) => ({ value: call.input.value, agent: ctx.request.scope.agentId }),
    );
  },
};
