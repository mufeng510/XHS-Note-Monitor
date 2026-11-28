import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInstallerScript,
  checkForUpdate,
  isAllowedDownloadTarget,
  isAllowedDownloadUrl,
  parseRelease,
  type ReleasePayload
} from '../src/main/updater';

const legitUrl = 'https://github.com/mufeng510/XHS-Note-Monitor/releases/download/v0.1.2/XHS.Note.Monitor.Setup.0.1.2.exe';

function release(overrides: Partial<ReleasePayload> = {}): ReleasePayload {
  return {
    tag_name: 'v0.1.2',
    html_url: 'https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.1.2',
    published_at: '2026-11-28T10:00:00Z',
    assets: [{ name: 'XHS.Note.Monitor.Setup.0.1.2.exe', browser_download_url: legitUrl, size: 300_000_000 }],
    ...overrides
  };
}

test('只接受本项目 Releases 的 HTTPS 安装包链接', () => {
  assert.equal(isAllowedDownloadUrl(legitUrl), true);
  assert.equal(isAllowedDownloadUrl('http://github.com/mufeng510/XHS-Note-Monitor/releases/download/v0.1.2/a.exe'), false);
  assert.equal(isAllowedDownloadUrl('https://github.com/other/repo/releases/download/v0.1.2/a.exe'), false);
  assert.equal(isAllowedDownloadUrl('https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.1.2'), false);
  assert.equal(isAllowedDownloadUrl('not a url'), false);
});

test('下载重定向允许 GitHub 自有 CDN，拒绝第三方域名', () => {
  assert.equal(isAllowedDownloadTarget('https://release-assets.githubusercontent.com/github-production-release-asset/abc?sp=r'), true);
  assert.equal(isAllowedDownloadTarget('https://objects.githubusercontent.com/abc.exe'), true);
  assert.equal(isAllowedDownloadTarget('https://github.com/mufeng510/XHS-Note-Monitor/releases/download/v1/a.exe'), true);
  assert.equal(isAllowedDownloadTarget('https://evil.example/github-production-release-asset/a.exe'), false);
  assert.equal(isAllowedDownloadTarget('http://release-assets.githubusercontent.com/a.exe'), false);
});

test('有新版本时解析出可下载的安装包', () => {
  const result = parseRelease(release(), '0.1.1');
  assert.equal(result.status, 'available');
  assert.equal(result.info?.version, '0.1.2');
  assert.equal(result.info?.currentVersion, '0.1.1');
  assert.equal(result.info?.downloadUrl, legitUrl);
  assert.equal(result.info?.size, 300_000_000);
  assert.equal(result.info?.releaseUrl, 'https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.1.2');
});

test('同版本或更旧版本不提示更新', () => {
  assert.equal(parseRelease(release(), '0.1.2').status, 'up-to-date');
  assert.equal(parseRelease(release(), '0.2.0').status, 'up-to-date');
});

test('非法标签或无可信安装包时降级为错误', () => {
  assert.equal(parseRelease({ tag_name: 'nightly', assets: [] }, '0.1.1').status, 'error');
  const badAsset = release({ assets: [{ name: 'malware.exe', browser_download_url: 'https://evil.example/malware.exe' }] });
  assert.equal(parseRelease(badAsset, '0.1.1').status, 'error');
  assert.equal(parseRelease(release({ assets: [] }), '0.1.1').status, 'error');
});

test('静默安装脚本包含延迟、/S 参数与重启，并转义单引号', () => {
  const installer = "C:\\Program Files\\XHS's App\\setup.exe";
  const relaunch = 'C:\\Program Files\\XHS Note Monitor\\XHS Note Monitor.exe';
  const scriptPath = 'C:\\Temp\\helper.ps1';
  const script = buildInstallerScript(installer, relaunch, scriptPath);
  assert.match(script, /Start-Sleep -Seconds 2/);
  assert.match(script, /-ArgumentList '\/S'/);
  assert.match(script, /XHS''s App/);
  assert.match(script, /XHS Note Monitor\.exe/);
  assert.match(script, /Remove-Item/);

  const noRelaunch = buildInstallerScript(installer, undefined, scriptPath);
  assert.equal(noRelaunch.includes('XHS Note Monitor.exe'), false);
});

test('GitHub API 失败时返回 error 而不抛出异常', async () => {
  const failingFetch = (async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;
  const result = await checkForUpdate('0.1.1', failingFetch);
  assert.equal(result.status, 'error');
  assert.match(result.message ?? '', /503/);
});

test('checkForUpdate 使用注入的 fetch 解析真实响应形状', async () => {
  const okFetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => release()
  })) as unknown as typeof fetch;
  const result = await checkForUpdate('0.1.1', okFetch);
  assert.equal(result.status, 'available');
  assert.equal(result.info?.version, '0.1.2');
});
