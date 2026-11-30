import type { Page } from 'playwright';
import { NOTE_MANAGER_URL } from './browser-collector';
import { detectRisk } from './parse';

/** accounts.login_status 中除 unknown 外的取值。 */
export type DetectedLoginStatus = 'logged_in' | 'expired' | 'error';

export interface LoginStatusConfig {
  /** 测试可覆盖为本地 fixture URL */
  readonly noteManagerUrl?: string;
  readonly navigationTimeoutMs: number;
  readonly waitTimeoutMs: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface PageSnapshot {
  readonly url: string;
  readonly text: string;
  readonly hasCards: boolean;
}

const LOGIN_HINT = /扫码登录|请重新登录|登录已过期|登录失效|重新登录/;
const LOGIN_URL = /passport|login\?/i;
const CREATOR_HINT = /笔记管理|发布笔记|创作中心|数据概览/;

function readSnapshot(page: Page): Promise<PageSnapshot> {
  return page.evaluate(() => ({
    url: location.href,
    text: document.body.innerText.slice(0, 4000),
    hasCards: document.querySelectorAll('.note-card').length > 0
  })) as Promise<PageSnapshot>;
}

/**
 * 登录态检测：用账号独立 profile 的正常有头浏览器打开创作者中心笔记管理页，
 * 只读取页面正常展示的内容与 URL，不使用未公开接口、不绕过登录或验证码。
 *
 * 判据优先级：
 * 1. 登录页 URL / 登录提示文案 → expired；
 * 2. 笔记卡片或创作中心标识 → logged_in；
 * 3. 其它（含超时、页面结构不明）→ error。
 */
export async function detectLoginStatus(
  page: Page,
  config: LoginStatusConfig
): Promise<DetectedLoginStatus> {
  try {
    await page.goto(config.noteManagerUrl ?? NOTE_MANAGER_URL, {
      waitUntil: 'domcontentloaded',
      timeout: config.navigationTimeoutMs
    });
  } catch {
    return 'error';
  }

  const deadline = Date.now() + config.waitTimeoutMs;
  let snapshot: PageSnapshot | undefined;
  while (Date.now() < deadline) {
    try {
      snapshot = await readSnapshot(page);
    } catch {
      return 'error';
    }
    if (
      snapshot.hasCards ||
      CREATOR_HINT.test(snapshot.text) ||
      LOGIN_HINT.test(snapshot.text) ||
      LOGIN_URL.test(snapshot.url)
    ) {
      break;
    }
    await sleep(300);
  }
  if (!snapshot) return 'error';

  // 复用统一风控识别：只把登录相关信号映射到 expired，其余风控由监控状态处理。
  const risk = detectRisk(snapshot.text, snapshot.url);
  if (risk && (risk.class === 'login_expired' || risk.class === 'unexpected_redirect')) {
    return 'expired';
  }
  if (LOGIN_URL.test(snapshot.url) || LOGIN_HINT.test(snapshot.text)) return 'expired';
  if (snapshot.hasCards || CREATOR_HINT.test(snapshot.text)) return 'logged_in';
  return 'error';
}
