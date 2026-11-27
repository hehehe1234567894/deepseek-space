export const name = 'account-panel-text-only-executor'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.setExecutor({
    mode: 'native',
    describe() { return { schemas: [] } },
    async execute() { throw new Error('The account panel cannot execute tools.') },
  })
}
