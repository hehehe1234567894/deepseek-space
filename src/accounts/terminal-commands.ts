export function accountTerminalCommands() {
  switch (process.env.DSH_SPACE_DEPLOYMENT) {
    case 'container':
      return {
        accounts: 'docker compose exec panel deepseek-space accounts',
        config: 'docker compose exec panel nano /state/config.yaml',
        port: 'DSH_SPACE_ACCOUNTS_PORT=3791 docker compose up -d panel',
      }
    case 'native':
      return {
        accounts: 'deepseek-space accounts',
        config: 'nano ~/.local/share/deepseek-space/state/config.yaml',
        port: 'deepseek-space accounts web --port 3791',
      }
    case 'windows':
      return {
        accounts: '.\\deepseek-space.cmd accounts',
        config: 'notepad "$env:LOCALAPPDATA\\DeepSeekSpace\\state\\config.yaml"',
        port: '.\\deepseek-space.cmd accounts web --port 3791',
      }
    default:
      return {
        accounts: 'npm run accounts --',
        config: 'nano config.yaml',
        port: 'npm run accounts -- web --port 3791',
      }
  }
}
