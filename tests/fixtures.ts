import path from 'node:path'
import type { AppConfig, PersonaConfig } from '../src/types.js'

export function createTestConfig(tmpDir: string): AppConfig {
  return {
    baseDir: tmpDir,
    dsh: {
      provider: 'deepseek-official',
      model: 'deepseek-v4-flash',
      dshHome: path.join(tmpDir, '.dsh-home'),
      permissionMode: 'danger-full-access',
      onlyBoundSessions: false,
      boundSessionIds: [],
    },
    persona: {
      file: path.join(tmpDir, 'persona.yaml'),
    },
    storage: {
      sqlitePath: ':memory:',
      browserProfilesDir: path.join(tmpDir, 'profiles'),
    },
    browser: {
      executablePath: '/usr/bin/google-chrome',
      headless: true,
      slowMoMs: 0,
    },
    owner: {
      name: '主人',
      channels: {
        qq: '10086',
        bilibiliUid: '998877',
        douyinName: '小张同学',
        douyinUid: 'dy_9988',
        wecomUserId: 'zhangsan',
      },
    },
    platforms: {
      qq: {
        enabled: true,
        mode: 'onebot_v11',
        onebotWsUrl: 'ws://127.0.0.1:3001',
        onebotHttpUrl: 'http://127.0.0.1:3000',
        onebotAccessToken: 'secret-token',
        onebotReverseWsHost: '127.0.0.1',
        onebotReverseWsPort: 0,
        onebotReverseWsPath: '/onebot/v11/ws',
        officialAppId: '',
        officialClientSecret: '',
        officialApiBase: 'https://api.sgroup.qq.com',
        officialWebhookHost: '127.0.0.1',
        officialWebhookPort: 0,
        officialWebhookPath: '/qq/webhook',
        enableQzoneBrowser: true,
      },
      bilibili: {
        enabled: true,
        sessdata: 'mock_sessdata',
        biliJct: 'mock_jct',
        dedeUserId: '123456',
        defaultInterests: ['独立游戏', '音乐现场'],
        pollInboundSeconds: 0,
      },
      douyin: {
        enabled: true,
        defaultInterests: ['美食探店', '小猫'],
        pollInboundMinutes: 0,
      },
      wecom: {
        enabled: false,
        corpId: '',
        agentId: '',
        corpSecret: '',
        token: '',
        encodingAesKey: '',
        webhookHost: '127.0.0.1',
        webhookPort: 0,
        webhookPath: '/wecom/callback',
        apiBase: 'https://qyapi.weixin.qq.com',
      },
    },
    rhythm: {
      mode: 'natural',
      allowMultiMessage: true,
      typingEnabled: true,
      interMessageMinSeconds: 2,
      interMessageMaxSeconds: 4,
      inboundDebounceMs: 0,
    },
    proactive: {
      enabled: true,
      timezoneOffset: 8,
      quietHours: [0, 7],
      minContactIntervalMinutes: 120,
      roamIntervalMinutes: 45,
      heartbeatTickMinutes: 10,
    },
    system1: {
      provider: 'heuristic',
      baseUrl: 'http://127.0.0.1:8000',
      endpointPath: '/v1/systemone',
      apiKey: '',
      timeoutMs: 1000,
      fallbackToHeuristic: true,
    },
    outbox: {
      observeMode: false,
      dailyLimits: {
        maxPublicCommentsPerDay: 2,
        maxPublicPostsPerDay: 2,
        maxLikesPerDay: 15,
        maxDailyAutonomousWakes: 24,
      },
    },
    features: {
      proactiveContact: true,
      autonomousRoam: true,
      ambientLifeEvents: true,
      publicPosting: true,
      publicCommenting: true,
      memoryConsolidation: true,
    },
    vision: {
      enabled: false,
      baseUrl: '',
      apiKey: '',
      model: '',
      timeoutMs: 5000,
      maxImagesPerTurn: 3,
    },
    worldContext: {
      enabled: false,
      city: '杭州',
      weatherCacheMinutes: 60,
      timeoutMs: 3000,
    },
    dashboard: {
      enabled: false,
      host: '127.0.0.1',
      port: 0,
      authToken: '',
    },
  }
}

export function createTestPersona(): PersonaConfig {
  return {
    identity: {
      name: '林夏',
      age: '24',
      gender: '女',
      role: '好朋友',
      city: '杭州',
      occupation: '插画师',
      style: ['说话短促自然'],
    },
    coreTraits: ['喜欢逛B站', '爱看猫'],
    dailySchedule: [
      {
        startHour: 0,
        endHour: 7,
        phase: '深夜/睡眠',
        activity: '休息睡觉',
        moodHint: '安静',
      },
      {
        startHour: 7,
        endHour: 24,
        phase: '日常活跃',
        activity: '画图和刷视频',
        moodHint: '轻松',
      },
    ],
    backstory: [
      { id: 'cat', text: '楼下便利店有三花猫', visibility: 'public', revealStage: 1 },
      { id: 'secret-work', text: '在筹备个人画册', visibility: 'hidden', revealStage: 3 },
    ],
    secrets: [
      {
        id: 'sec-1',
        text: '偷偷写了一本生活日记',
        revealCondition: '关系达到 close 时',
      },
    ],
    platformEtiquette: {
      qq: { role: '日常私聊', tone: '短句口语', suitableFor: '闲聊问候' },
      bilibili: { role: '兴趣交流', tone: '聊长视频和UP主', suitableFor: '推长视频和发动态' },
      douyin: { role: '轻松分享', tone: '一句话吐槽', suitableFor: '发搞笑短视频' },
      wecom: { role: '微信直达提醒', tone: '温暖简洁', suitableFor: '微信聊天与重要约定提醒' },
    },
  }
}
