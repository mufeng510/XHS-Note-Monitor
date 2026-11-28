/**
 * 版本号比较。仅用于判断 GitHub Release 是否比当前安装版更新。
 * 支持可选 `v` 前缀与预发布后缀（如 `1.2.3-beta`）；非数字段按 0 处理。
 * 返回：a > b → 1；a < b → -1；相等 → 0。
 */
export function compareVersions(a: string, b: string): number {
  const numbers = (value: string): number[] => {
    const match = /^v?(\d+(?:\.\d+)*)/i.exec(String(value ?? '').trim());
    if (!match) return [];
    return match[1].split('.').map((part) => Number(part) || 0);
  };

  const left = numbers(a);
  const right = numbers(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff > 0) return 1;
    if (diff < 0) return -1;
  }

  // 数字相同：正式版视为比预发布版新。
  const leftPrerelease = /-/i.test(String(a ?? ''));
  const rightPrerelease = /-/i.test(String(b ?? ''));
  if (leftPrerelease !== rightPrerelease) return leftPrerelease ? -1 : 1;
  return 0;
}

/** latest 是否严格新于 current。 */
export function isNewerVersion(latest: string, current: string): boolean {
  return compareVersions(latest, current) > 0;
}
