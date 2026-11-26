import type { Page } from 'playwright';
import { detectRisk, normalizeCard } from './parse';
import type { CollectedNote, CollectFailureShape, RawCard, RawNoteFields } from './types';

export const NOTE_MANAGER_URL = 'https://creator.xiaohongshu.com/new/note-manager';

export interface CollectorConfig {
  /** 测试可覆盖为本地 fixture URL */
  readonly noteManagerUrl?: string;
  readonly navigationTimeoutMs: number;
  readonly totalTimeoutMs: number;
  readonly lazyWaitMs: number;
  readonly maxScrollRounds: number;
}

export interface CollectionBatch {
  readonly accountId: number;
  readonly taskId: number;
  readonly collectedAt: string;
  readonly notes: readonly CollectedNote[];
  readonly failures: readonly CollectFailureShape[];
  readonly listState: {
    readonly cardsSeen: number;
    readonly dedupedCount: number;
    readonly lazyLoadCompleted: boolean;
  };
}

export type CollectResult =
  | { readonly ok: true; readonly batch: CollectionBatch }
  | { readonly ok: false; readonly failure: CollectFailureShape; readonly partial?: CollectionBatch };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 从 DOM 读取卡片为纯对象；只使用可行性报告中验证过的选择器。 */
export async function readCards(page: Page): Promise<RawCard[]> {
  return page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.note-card'));
    return cards.map((card) => {
      let noteId: string | null = null;
      const impression = card.getAttribute('data-impression');
      if (impression) {
        try {
          const parsed = JSON.parse(impression) as {
            noteTarget?: { value?: { noteId?: string } };
          };
          noteId = parsed.noteTarget?.value?.noteId ?? null;
        } catch {
          noteId = null;
        }
      }
      const title = card.querySelector('.note-card__title')?.textContent ?? null;
      const time = card.querySelector('.note-card__time')?.textContent ?? null;
      const stats = Array.from(card.querySelectorAll('.note-card__stat')).map(
        (el) => el.textContent ?? null
      );
      const cover = card.querySelector('.note-card__media img')?.getAttribute('src') ?? null;
      return { noteId, title, time, stats, coverUrl: cover };
    });
  });
}

async function riskFromPage(page: Page): Promise<CollectFailureShape | null> {
  const text = await page.evaluate(() => document.body.innerText.slice(0, 4000));
  return detectRisk(text, page.url());
}

/** 等待列表稳定：先等首张卡片，再滚动/等待直到卡片数不再增长。 */
export async function waitForStableCards(page: Page, config: CollectorConfig): Promise<boolean> {
  try {
    await page.waitForSelector('.note-card', { timeout: config.navigationTimeoutMs });
  } catch {
    return false;
  }
  let previous = 0;
  let stableRounds = 0;
  for (let round = 0; round < config.maxScrollRounds; round += 1) {
    await sleep(config.lazyWaitMs);
    const count = await page.evaluate(() => document.querySelectorAll('.note-card').length);
    const loading = await page.evaluate(() =>
      document.body.innerText.includes('正在加载中')
    );
    if (!loading && count === previous) {
      stableRounds += 1;
      if (stableRounds >= 2) return true;
    } else {
      stableRounds = 0;
    }
    previous = count;
    await page.evaluate(() => {
      const container = document.querySelector('div.content');
      if (container && container.scrollHeight > container.clientHeight) {
        container.scrollTop = container.scrollHeight;
      }
    });
  }
  return false;
}

/** 采集入口：不接触数据库/阈值/通知，只返回结构化批次或失败。 */
export async function collect(
  page: Page,
  config: CollectorConfig,
  accountId: number,
  taskId: number
): Promise<CollectResult> {
  const collectedAt = new Date().toISOString();
  const failures: CollectFailureShape[] = [];
  try {
    await page.goto(config.noteManagerUrl ?? NOTE_MANAGER_URL, {
      waitUntil: 'domcontentloaded',
      timeout: config.navigationTimeoutMs
    });
  } catch (error) {
    return {
      ok: false,
      failure: {
        class: 'network',
        message: String(error).slice(0, 200),
        at: collectedAt,
        retryable: true
      }
    };
  }

  const risk = await riskFromPage(page);
  if (risk) return { ok: false, failure: risk };

  const lazyLoadCompleted = await waitForStableCards(page, config);
  const riskAfterLoad = await riskFromPage(page);
  if (riskAfterLoad) return { ok: false, failure: riskAfterLoad };

  const rawCards = await readCards(page);
  if (rawCards.length === 0) {
    return {
      ok: false,
      failure: {
        class: 'page_structure_changed',
        message: '未找到 .note-card，页面结构可能已变化',
        at: collectedAt,
        retryable: false
      }
    };
  }

  const seen = new Set<string>();
  const notes: CollectedNote[] = [];
  for (const raw of rawCards) {
    const note = normalizeCard(raw, collectedAt);
    if (!note) continue;
    if (seen.has(note.fields.platformNoteId)) continue;
    seen.add(note.fields.platformNoteId);
    notes.push(note);
  }

  const partial: CollectionBatch = {
    accountId,
    taskId,
    collectedAt,
    notes,
    failures,
    listState: {
      cardsSeen: rawCards.length,
      dedupedCount: notes.length,
      lazyLoadCompleted
    }
  };
  if (!lazyLoadCompleted) {
    failures.push({
      class: 'timeout',
      message: '列表懒加载未在限定轮次内稳定，结果可能不完整',
      at: collectedAt,
      retryable: true
    });
  }
  return { ok: true, batch: partial };
}

/** 可选：点击封面取得完整笔记链接（含 xsec_token）。仅在需要时调用，避免多余访问。 */
export async function resolveNoteUrl(page: Page, index: number): Promise<string | null> {
  const covers = page.locator('.note-card__cover');
  if (index >= (await covers.count())) return null;
  const context = page.context();
  const before = new Set(context.pages());
  await covers.nth(index).click();
  const newPage = context.pages().find((p) => !before.has(p));
  if (!newPage) return null;
  await newPage.waitForLoadState('domcontentloaded');
  const url = newPage.url();
  await newPage.close();
  return url.includes('/explore/') ? url : null;
}

export type { RawNoteFields };
