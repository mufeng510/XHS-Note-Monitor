import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app } from 'electron';
import { isNewerVersion } from '../core/version';

/** 只允许本项目 GitHub Releases 的资产，避免下载到第三方可执行文件。 */
export const REPO_SLUG = 'mufeng510/XHS-Note-Monitor';
const RELEASES_PREFIX = `/${REPO_SLUG}/releases/download/`;
const API_URL = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;

export type UpdateStatus = 'available' | 'up-to-date' | 'error';

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  releaseUrl: string;
  downloadUrl: string;
  fileName: string;
  size: number;
  publishedAt: string | null;
}

export interface UpdateResult {
  status: UpdateStatus;
  info?: UpdateInfo;
  message?: string;
}

export interface DownloadProgress {
  downloaded: number;
  total: number;
  percent: number;
}

interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface ReleasePayload {
  tag_name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  assets?: unknown;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** 校验下载链接必须指向本项目 Releases 的 HTTPS 资产。 */
export function isAllowedDownloadUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && parsed.hostname === 'github.com'
      && parsed.pathname.startsWith(RELEASES_PREFIX);
  } catch {
    return false;
  }
}

/**
 * 下载最终落地地址校验。GitHub 会把 Release 资产重定向到自己的 CDN，
 * 因此最终 URL 的主机名不再是 github.com，但仍必须是 GitHub 控制的域名。
 */
export function isAllowedDownloadTarget(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && (parsed.hostname === 'github.com'
        || parsed.hostname === 'objects.githubusercontent.com'
        || parsed.hostname === 'release-assets.githubusercontent.com');
  } catch {
    return false;
  }
}

/** 把 GitHub Release 响应解析为 UI 可用的更新信息。 */
export function parseRelease(payload: ReleasePayload, currentVersion: string): UpdateResult {
  const tag = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
  const version = tag.replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    return { status: 'error', message: '最新版本信息格式无效' };
  }

  const releaseUrl = typeof payload.html_url === 'string' && payload.html_url.startsWith('https://github.com/')
    ? payload.html_url
    : `https://github.com/${REPO_SLUG}/releases/tag/${tag || `v${version}`}`;

  if (!isNewerVersion(version, currentVersion)) {
    return { status: 'up-to-date', info: { version, currentVersion, releaseUrl, downloadUrl: '', fileName: '', size: 0, publishedAt: null } };
  }

  const assets = Array.isArray(payload.assets) ? payload.assets : [];
  const asset = assets.find((candidate): candidate is ReleaseAsset => {
    if (!candidate || typeof candidate !== 'object') return false;
    const item = candidate as Partial<ReleaseAsset>;
    return typeof item.name === 'string'
      && /setup/i.test(item.name)
      && item.name.toLowerCase().endsWith('.exe')
      && typeof item.browser_download_url === 'string'
      && isAllowedDownloadUrl(item.browser_download_url);
  });

  if (!asset) {
    return { status: 'error', message: '最新发布中没有可下载的安装包', info: { version, currentVersion, releaseUrl, downloadUrl: '', fileName: '', size: 0, publishedAt: null } };
  }

  return {
    status: 'available',
    info: {
      version,
      currentVersion,
      releaseUrl,
      downloadUrl: asset.browser_download_url,
      fileName: asset.name,
      size: typeof asset.size === 'number' ? asset.size : 0,
      publishedAt: typeof payload.published_at === 'string' ? payload.published_at : null
    }
  };
}

/** 检查 GitHub 上的最新 Release；网络失败一律降级为 error，不影响主程序。 */
export async function checkForUpdate(currentVersion: string, fetchImpl: FetchLike = fetch): Promise<UpdateResult> {
  try {
    const response = await fetchImpl(API_URL, {
      headers: { 'User-Agent': 'XHS-Note-Monitor', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(12_000)
    });
    if (!response.ok) {
      return { status: 'error', message: `GitHub 返回 HTTP ${response.status}` };
    }
    return parseRelease((await response.json()) as ReleasePayload, currentVersion);
  } catch (error) {
    const message = error instanceof Error ? error.message : '网络请求失败';
    return { status: 'error', message };
  }
}

/** 下载安装包到系统临时目录，实时回报进度。 */
export async function downloadUpdate(
  info: UpdateInfo,
  onProgress: (progress: DownloadProgress) => void,
  fetchImpl: FetchLike = fetch
): Promise<string> {
  if (!isAllowedDownloadUrl(info.downloadUrl)) {
    throw new Error('下载地址不在允许的 GitHub Release 范围内');
  }

  const response = await fetchImpl(info.downloadUrl, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!response.ok || !response.body) {
    throw new Error(`下载失败：HTTP ${response.status}`);
  }
  if (!isAllowedDownloadTarget(response.url)) {
    throw new Error('下载被重定向到非 GitHub 地址');
  }

  const total = Number(response.headers.get('content-length')) || info.size || 0;
  let downloaded = 0;
  const source = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>);
  const reporter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      downloaded += chunk.length;
      onProgress({
        downloaded,
        total,
        percent: total > 0 ? Math.min(100, Math.round((downloaded * 100) / total)) : 0
      });
      callback(null, chunk);
    }
  });

  const destination = path.join(
    app.getPath('temp'),
    `xhs-note-monitor-update-${info.version}-${Date.now()}.exe`
  );
  await pipeline(source, reporter, fs.createWriteStream(destination));
  return destination;
}

/** PowerShell 单引号字符串（单引号翻倍转义）。 */
function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * 生成延迟静默安装脚本。Electron 可执行文件不支持 node 的 `-e` 参数，
 * 因此改用独立的 PowerShell 脚本文件；主进程退出后脚本仍能继续执行。
 */
export function buildInstallerScript(
  installerPath: string,
  relaunchPath: string | undefined,
  scriptPath: string
): string {
  const lines = [
    'Start-Sleep -Seconds 2',
    `Start-Process -FilePath ${psQuote(installerPath)} -ArgumentList '/S' -Wait`,
    ...(relaunchPath ? [`Start-Process -FilePath ${psQuote(relaunchPath)}`] : []),
    `Remove-Item -LiteralPath ${psQuote(scriptPath)} -Force -ErrorAction SilentlyContinue`
  ];
  return `${lines.join('\n')}\n`;
}

/** 延迟启动静默安装，并在安装结束后重启应用。 */
export function installUpdateSilently(installerPath: string, relaunchPath: string | undefined): void {
  const scriptPath = path.join(
    app.getPath('temp'),
    `xhs-note-monitor-update-helper-${Date.now()}.ps1`
  );
  fs.writeFileSync(scriptPath, buildInstallerScript(installerPath, relaunchPath, scriptPath), 'utf8');
  const helper = spawn('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden',
    '-File', scriptPath
  ], { detached: true, stdio: 'ignore', windowsHide: true });
  helper.unref();
}
