import { createLogger } from '../logger.js'
import type { WorldContextConfig, WorldContextSnapshot } from '../types.js'

const logger = createLogger('world-context')

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

const CITY_COORDS: Record<string, { lat: number; lon: number }> = {
  杭州: { lat: 30.2741, lon: 120.1551 },
  北京: { lat: 39.9042, lon: 116.4074 },
  上海: { lat: 31.2304, lon: 121.4737 },
  广州: { lat: 23.1291, lon: 113.2644 },
  深圳: { lat: 22.5431, lon: 114.0579 },
  成都: { lat: 30.5728, lon: 104.0668 },
  武汉: { lat: 30.5928, lon: 114.3055 },
  南京: { lat: 32.0603, lon: 118.7969 },
  西安: { lat: 34.3416, lon: 108.9398 },
  重庆: { lat: 29.563, lon: 106.5516 },
  苏州: { lat: 31.2989, lon: 120.5853 },
  天津: { lat: 39.3434, lon: 117.3616 },
  长沙: { lat: 28.2282, lon: 112.9388 },
  厦门: { lat: 24.4798, lon: 118.0894 },
  青岛: { lat: 36.0671, lon: 120.3826 },
  哈尔滨: { lat: 45.8038, lon: 126.535 },
  香港: { lat: 22.3193, lon: 114.1694 },
  台北: { lat: 25.033, lon: 121.5654 },
}

const SOLAR_HOLIDAYS: Record<string, string> = {
  '1-1': '元旦',
  '2-14': '情人节',
  '5-1': '劳动节',
  '6-1': '儿童节',
  '10-1': '国庆节',
  '10-31': '万圣节',
  '11-11': '双十一',
  '12-25': '圣诞节',
}

const LUNAR_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

function formatLunarDayZh(dayNum: number): string {
  if (!Number.isFinite(dayNum) || dayNum <= 0) return ''
  if (dayNum <= 10) return `初${dayNum === 10 ? '十' : LUNAR_DIGITS[dayNum]}`
  if (dayNum < 20) return `十${LUNAR_DIGITS[dayNum - 10]}`
  if (dayNum === 20) return '二十'
  if (dayNum < 30) return `廿${LUNAR_DIGITS[dayNum - 20]}`
  return '三十'
}

export function buildCalendarContext(
  now: Date,
  timezoneOffset: number,
): {
  weekdayLabel: string
  isWeekend: boolean
  lunarDate: string
  holidayName?: string
} {
  const shifted = new Date(now.getTime() + timezoneOffset * 3_600_000)
  const dow = shifted.getUTCDay()
  const weekdayLabel = WEEKDAYS_ZH[dow] ?? '周一'
  const isWeekend = dow === 0 || dow === 6
  const solarMonth = shifted.getUTCMonth() + 1
  const solarDay = shifted.getUTCDate()
  const solarKey = `${solarMonth}-${solarDay}`

  let lunarMonth = ''
  let lunarDayNum = 0
  let lunarDate = ''
  try {
    const noonUtc = new Date(
      Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), 12, 0, 0),
    )
    const fmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    })
    const parts = fmt.formatToParts(noonUtc)
    const rawMonth = parts.find((p) => p.type === 'month')?.value ?? ''
    const rawDay = parts.find((p) => p.type === 'day')?.value ?? ''
    lunarMonth = rawMonth === '一月' ? '正月' : rawMonth
    lunarDayNum = Number.parseInt(rawDay, 10) || 0
    const dayZh = formatLunarDayZh(lunarDayNum)
    if (lunarMonth && dayZh) {
      lunarDate = `农历${lunarMonth}${dayZh}`
    }
  } catch {
    lunarDate = ''
  }

  let lunarHoliday: string | undefined
  if (lunarMonth && !lunarMonth.startsWith('闰')) {
    if (lunarMonth === '正月' && lunarDayNum === 1) lunarHoliday = '春节'
    else if (lunarMonth === '正月' && lunarDayNum === 15) lunarHoliday = '元宵节'
    else if ((lunarMonth === '五月' || lunarMonth === '五月') && lunarDayNum === 5)
      lunarHoliday = '端午节'
    else if (lunarMonth === '七月' && lunarDayNum === 7) lunarHoliday = '七夕'
    else if (lunarMonth === '八月' && lunarDayNum === 15) lunarHoliday = '中秋节'
    else if (lunarMonth === '九月' && lunarDayNum === 9) lunarHoliday = '重阳节'
    else if ((lunarMonth === '腊月' || lunarMonth === '十二月') && lunarDayNum === 8)
      lunarHoliday = '腊八节'
  }

  const holidayName = lunarHoliday ?? SOLAR_HOLIDAYS[solarKey]
  return {
    weekdayLabel,
    isWeekend,
    lunarDate,
    ...(holidayName ? { holidayName } : {}),
  }
}

export function describeWmoWeatherCode(code: number): string {
  if (code === 0) return '晴朗'
  if (code === 1) return '大部晴朗'
  if (code === 2) return '局部多云'
  if (code === 3) return '阴天'
  if (code === 45 || code === 48) return '有雾'
  if (code === 51 || code === 53 || code === 55) return '毛毛雨'
  if (code === 56 || code === 57) return '冻毛毛雨'
  if (code === 61) return '小雨'
  if (code === 63) return '中雨'
  if (code === 65) return '大雨'
  if (code === 66 || code === 67) return '冻雨'
  if (code === 71) return '小雪'
  if (code === 73) return '中雪'
  if (code === 75 || code === 77) return '大雪'
  if (code >= 80 && code <= 82) return '阵雨'
  if (code === 85 || code === 86) return '阵雪'
  if (code >= 95 && code <= 99) return '雷阵雨'
  return '多云'
}

export class WorldContextService {
  private readonly fetchFn: typeof fetch
  private readonly geocodedCache = new Map<string, { lat: number; lon: number }>()

  constructor(
    private readonly config: WorldContextConfig,
    private readonly fallbackCity: string,
    private readonly timezoneOffset: number,
    fetchFn?: typeof fetch,
  ) {
    this.fetchFn = fetchFn ?? fetch
  }

  async fetchSnapshot(now: Date = new Date()): Promise<WorldContextSnapshot> {
    const city = (this.config.city.trim() || this.fallbackCity.trim() || '杭州').replace(/市$/, '')
    const cal = buildCalendarContext(now, this.timezoneOffset)

    let weatherText: string | undefined
    let temperatureC: number | undefined
    let apparentTemperatureC: number | undefined
    let weatherCode: number | undefined

    if (this.config.enabled) {
      try {
        const coords = await this.resolveCoordinates(city)
        if (coords) {
          const url =
            `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}` +
            '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&timezone=auto'
          const res = await this.fetchFn(url, {
            signal: AbortSignal.timeout(this.config.timeoutMs),
          })
          if (res.ok) {
            const json = (await res.json()) as {
              current?: {
                temperature_2m?: number
                apparent_temperature?: number
                weather_code?: number
              }
            }
            if (json.current) {
              if (typeof json.current.temperature_2m === 'number') {
                temperatureC = Math.round(json.current.temperature_2m * 10) / 10
              }
              if (typeof json.current.apparent_temperature === 'number') {
                apparentTemperatureC = Math.round(json.current.apparent_temperature * 10) / 10
              }
              if (typeof json.current.weather_code === 'number') {
                weatherCode = json.current.weather_code
                weatherText = describeWmoWeatherCode(weatherCode)
              }
            }
          }
        }
      } catch (err) {
        logger.debug('Open-Meteo weather fetch skipped, using calendar context only', err)
      }
    }

    const parts: string[] = [
      `${cal.weekdayLabel}${cal.isWeekend ? '（周末）' : '（工作日）'}`,
    ]
    if (cal.lunarDate) parts.push(cal.lunarDate)
    if (cal.holidayName) parts.push(`节日：${cal.holidayName}`)
    if (weatherText && temperatureC !== undefined) {
      const feels =
        apparentTemperatureC !== undefined && Math.abs(apparentTemperatureC - temperatureC) >= 2
          ? `（体感 ${apparentTemperatureC}°C）`
          : ''
      parts.push(`${city}当前天气：${weatherText} ${temperatureC}°C${feels}`)
    } else if (weatherText) {
      parts.push(`${city}当前天气：${weatherText}`)
    }

    return {
      city,
      ...(weatherText ? { weatherText } : {}),
      ...(temperatureC !== undefined ? { temperatureC } : {}),
      ...(apparentTemperatureC !== undefined ? { apparentTemperatureC } : {}),
      ...(weatherCode !== undefined ? { weatherCode } : {}),
      weekdayLabel: cal.weekdayLabel,
      isWeekend: cal.isWeekend,
      lunarDate: cal.lunarDate,
      ...(cal.holidayName ? { holidayName: cal.holidayName } : {}),
      summaryText: parts.join(' | '),
      fetchedAt: now.toISOString(),
    }
  }

  private async resolveCoordinates(city: string): Promise<{ lat: number; lon: number } | null> {
    if (
      typeof this.config.latitude === 'number' &&
      typeof this.config.longitude === 'number'
    ) {
      return { lat: this.config.latitude, lon: this.config.longitude }
    }
    const direct = CITY_COORDS[city]
    if (direct) return direct
    const cached = this.geocodedCache.get(city)
    if (cached) return cached

    const res = await this.fetchFn(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh`,
      { signal: AbortSignal.timeout(this.config.timeoutMs) },
    )
    if (!res.ok) return null
    const json = (await res.json()) as {
      results?: Array<{ latitude?: number; longitude?: number }>
    }
    const first = json.results?.[0]
    if (typeof first?.latitude === 'number' && typeof first?.longitude === 'number') {
      const coords = { lat: first.latitude, lon: first.longitude }
      this.geocodedCache.set(city, coords)
      return coords
    }
    return null
  }
}
