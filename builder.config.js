// electron-builder 配置：随安装包附带 Playwright 匹配的 Chromium。
const path = require('node:path');
const { chromium } = require('playwright');

const executable = chromium.executablePath();
const chromiumDir = path.dirname(path.dirname(executable)); // .../ms-playwright/chromium-1255

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.local.xhsnotemonitor',
  productName: 'XHS Note Monitor',
  directories: { output: 'release' },
  files: ['dist/**/*', 'package.json'],
  extraResources: [
    {
      from: chromiumDir,
      to: 'playwright/chromium-1255',
      filter: ['**/*']
    }
  ],
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }]
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true
  },
  asar: true
};
