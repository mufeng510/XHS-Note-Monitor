/** 失败分类：retryable=false 对应风控红线，禁止自动重试。taskbook §3、§11。 */
export type FailureClass =
  | 'network'
  | 'timeout'
  | 'field_missing'
  | 'login_expired'
  | 'captcha'
  | 'security_check'
  | 'access_restricted'
  | 'unexpected_redirect'
  | 'page_structure_changed'
  | 'browser_crashed'
  | 'note_unavailable';

export const NON_RETRYABLE: readonly FailureClass[] = [
  'login_expired',
  'captcha',
  'security_check',
  'access_restricted',
  'unexpected_redirect',
  'page_structure_changed',
  'browser_crashed'
];

export function isRetryable(failure: FailureClass): boolean {
  return !NON_RETRYABLE.includes(failure);
}
