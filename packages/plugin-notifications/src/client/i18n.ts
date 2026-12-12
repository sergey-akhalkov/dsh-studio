/**
 * The bundle's one locale namespace and its English dictionary. Visible text
 * outside the component tree (the system notification) also comes from here.
 */

/** The Client locale namespace. */
export const NS = 'dsh-studio-notifications'

/** The locale service's translate function. */
export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string

/** Every visible string the bundle owns. */
export const EN: Readonly<Record<string, string>> = {
  'os.untitled': 'Session',
  'os.finished': 'Turn finished',
  'os.summary': '{count} sessions finished',
  'os.waiting': 'Waiting for you',
  'os.approval': 'Approval needed',
  'os.question': 'A question needs your answer',
  'os.planReview': 'A plan needs your review',
  'settings.title': 'Notifications',
  'settings.enabled': 'Notify when a turn finishes or an interaction waits',
  'settings.sound': 'Play a sound',
  'settings.system': 'Use system notifications',
  'settings.permission': 'Allow system notifications',
  'settings.permissionDenied': 'System notifications are blocked in the browser settings.',
  'settings.permissionUnsupported': 'This surface has no system notifications.',
}
