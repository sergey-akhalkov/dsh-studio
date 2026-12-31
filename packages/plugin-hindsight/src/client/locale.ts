/** Localized labels for the Hindsight memory settings section. */

export const NS = 'dsh-studio-hindsight'
export type Translate = (key: string, params?: Readonly<Record<string, unknown>>) => string

export interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind?(namespace: string): Translate
}

export const EN: Readonly<Record<string, string>> = {
  'Hindsight memory': 'Hindsight memory',
  'Hindsight memory settings': 'Hindsight memory settings',
  'Checking memory status…': 'Checking memory status…',
  'Memory status is unavailable': 'Memory status is unavailable',
  Retry: 'Retry',
  'Local memory': 'Local memory',
  'Local memory is ready': 'Local memory is ready',
  'Standalone memory runs on this PC without a backup remote.':
    'Standalone memory runs on this PC without a backup remote.',
  'Not set up': 'Not set up',
  'Cluster memory is ready': 'Cluster memory is ready',
  'Set up cluster memory': 'Set up cluster memory',
  'Open credentials': 'Open credentials',
  'Back up now': 'Back up now',
  Reconfigure: 'Reconfigure',
  'Backup delayed': 'Backup delayed',
  'PC-1 keeps serving memory': 'PC-1 keeps serving memory',
  'Check remote now': 'Check remote now',
  'Back up locally now': 'Back up locally now',
  'Restore blocked': 'Restore blocked',
  'Memory is not available': 'Memory is not available',
  'No empty database was opened.': 'No empty database was opened.',
  'Retry restore': 'Retry restore',
  'Review settings': 'Review settings',
  'Read-only': 'Read-only',
  'Only the owner can change cluster memory settings.':
    'Only the owner can change cluster memory settings.',
  'Full backup contents': 'Full backup contents',
  'Two-voter failover note': 'Two-voter failover note',
  Repository: 'Repository',
  'Repository URL': 'Repository URL',
  'Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.':
    'Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.',
  'Repository branch': 'Repository branch',
  'Branch name is invalid.': 'Branch name is invalid.',
  'Backup schedule': 'Backup schedule',
  'Every 5 minutes': 'Every 5 minutes',
  'Every 15 minutes': 'Every 15 minutes',
  'Every 60 minutes': 'Every 60 minutes',
  Continue: 'Continue',
  Back: 'Back',
  Cancel: 'Cancel',
  Credentials: 'Credentials',
  'DeepSeek API key': 'DeepSeek API key',
  'Git access': 'Git access',
  Configured: 'Configured',
  'Not configured': 'Not configured',
  Unreadable: 'Unreadable',
  Configure: 'Configure',
  Replace: 'Replace',
  Save: 'Save',
  Close: 'Close',
  'Continue is disabled until both credentials are configured.':
    'Continue is disabled until both credentials are configured.',
  Initialize: 'Initialize',
  'Initialize memory': 'Initialize memory',
  'Save changes': 'Save changes',
  'Owner confirmation': 'Owner confirmation',
  'Waiting for owner approval…': 'Waiting for owner approval…',
  Approved: 'Approved',
  'Owner confirmed. Starting memory…': 'Owner confirmed. Starting memory…',
  'First start can take several minutes while the runtime is prepared and backed-up memory is restored. Keep this window open.':
    'First start can take several minutes while the runtime is prepared and backed-up memory is restored. Keep this window open.',
  'Open verification page': 'Open verification page',
  'This request expires after two minutes.': 'This request expires after two minutes.',
  'Cancel approval': 'Cancel approval',
  'Try again': 'Try again',
  'Owner denied this request. Nothing was changed.':
    'Owner denied this request. Nothing was changed.',
  'Owner confirmation was cancelled. Nothing was changed.':
    'Owner confirmation was cancelled. Nothing was changed.',
  'Owner confirmation expired. Start a new confirmation to try again.':
    'Owner confirmation expired. Start a new confirmation to try again.',
  'Credential value is required.': 'Credential value is required.',
  'The credential was saved.': 'The credential was saved.',
  'The credential store could not save the value. Request a new confirmation and try again.':
    'The credential store could not save the value. Request a new confirmation and try again.',
  'Settings saved.': 'Settings saved.',
  'Memory initialized and verified.': 'Memory initialized and verified.',
  'Memory was not initialized. Your draft was kept; review the cause and request a new confirmation.':
    'Memory was not initialized. Your draft was kept; review the cause and request a new confirmation.',
  'Local backup queued. It will publish when the remote is available.':
    'Local backup queued. It will publish when the remote is available.',
  'Remote check completed.': 'Remote check completed.',
  'Restore retry completed.': 'Restore retry completed.',
  'Remote check is running…': 'Remote check is running…',
  'Local backup is queued…': 'Local backup is queued…',
  'Restore retry is running…': 'Restore retry is running…',
  'Settings could not be saved. Your draft was kept.':
    'Settings could not be saved. Your draft was kept.',
  'The repository is not reachable yet. Check the remote and try again.':
    'The repository is not reachable yet. Check the remote and try again.',
  'Existing memory on other PCs is not merged automatically.':
    'Existing memory on other PCs is not merged automatically.',
  'Target PC': 'Target PC',
  'Settings revision': 'Settings revision',
  'Credential kind': 'Credential kind',
  'Credential mode': 'Credential mode',
  'Write-only credential': 'Write-only credential',
  'Enter a credential': 'Enter a credential',
  'Masked input is never shown after saving.': 'Masked input is never shown after saving.',
  'Standalone local settings do not require owner approval.':
    'Standalone local settings do not require owner approval.',
  'Saving or replacing a cluster credential requires owner approval.':
    'Saving or replacing a cluster credential requires owner approval.',
  Unavailable: 'Unavailable',
  Checking: 'Checking',
  Ready: 'Ready',
  Writer: 'Writer',
  'Last complete backup': 'Last complete backup',
  Mirror: 'Mirror',
  'Up to date': 'Up to date',
  'Waiting for publication': 'Waiting for publication',
  'Local changes waiting': 'Local changes waiting',
  Runtime: 'Runtime',
  Health: 'Health',
  Ownership: 'Ownership',
}

export const RU: Readonly<Record<string, string>> = {
  'Hindsight memory': 'Память Hindsight',
  'Hindsight memory settings': 'Настройки памяти Hindsight',
  'Checking memory status…': 'Проверка состояния памяти…',
  'Memory status is unavailable': 'Состояние памяти недоступно',
  Retry: 'Повторить',
  'Local memory': 'Локальная память',
  'Local memory is ready': 'Локальная память готова',
  'Standalone memory runs on this PC without a backup remote.':
    'Автономная память работает на этом ПК без резервного remote.',
  'Not set up': 'Не настроено',
  'Cluster memory is ready': 'Кластерная память готова',
  'Set up cluster memory': 'Настроить кластерную память',
  'Open credentials': 'Открыть учётные данные',
  'Back up now': 'Создать резервную копию',
  Reconfigure: 'Настроить заново',
  'Backup delayed': 'Резервная копия задержана',
  'PC-1 keeps serving memory': 'PC-1 продолжает обслуживать память',
  'Check remote now': 'Проверить remote',
  'Back up locally now': 'Сохранить локально сейчас',
  'Restore blocked': 'Восстановление заблокировано',
  'Memory is not available': 'Память недоступна',
  'No empty database was opened.': 'Пустая база данных не открывалась.',
  'Retry restore': 'Повторить восстановление',
  'Review settings': 'Проверить настройки',
  'Read-only': 'Только чтение',
  'Only the owner can change cluster memory settings.':
    'Только владелец может изменять настройки кластерной памяти.',
  'Full backup contents': 'Состав полной резервной копии',
  'Two-voter failover note': 'Примечание о переключении двух голосующих',
  Repository: 'Репозиторий',
  'Repository URL': 'URL репозитория',
  'Repository URL must be a valid https://, ssh://git@ or git@host:path remote without credentials, query or fragment.':
    'URL репозитория должен быть корректным https://, ssh://git@ или git@host:path без учётных данных, query и fragment.',
  'Repository branch': 'Ветка репозитория',
  'Branch name is invalid.': 'Недопустимое имя ветки.',
  'Backup schedule': 'Расписание резервных копий',
  'Every 5 minutes': 'Каждые 5 минут',
  'Every 15 minutes': 'Каждые 15 минут',
  'Every 60 minutes': 'Каждые 60 минут',
  Continue: 'Продолжить',
  Back: 'Назад',
  Cancel: 'Отмена',
  Credentials: 'Учётные данные',
  'DeepSeek API key': 'API-ключ DeepSeek',
  'Git access': 'Доступ к Git',
  Configured: 'Настроено',
  'Not configured': 'Не настроено',
  Unreadable: 'Не читается',
  Configure: 'Настроить',
  Replace: 'Заменить',
  Save: 'Сохранить',
  Close: 'Закрыть',
  'Continue is disabled until both credentials are configured.':
    'Продолжить можно после настройки обоих параметров учётных данных.',
  Initialize: 'Инициализация',
  'Initialize memory': 'Инициализировать память',
  'Save changes': 'Сохранить изменения',
  'Owner confirmation': 'Подтверждение владельца',
  'Waiting for owner approval…': 'Ожидание одобрения владельца…',
  Approved: 'Подтверждено',
  'Owner confirmed. Starting memory…': 'Владелец подтвердил. Запускаю память…',
  'First start can take several minutes while the runtime is prepared and backed-up memory is restored. Keep this window open.':
    'Первый запуск может занять несколько минут: готовится runtime и восстанавливается резервная копия. Не закрывайте это окно.',
  'Open verification page': 'Открыть страницу подтверждения',
  'This request expires after two minutes.': 'Запрос действует две минуты.',
  'Cancel approval': 'Отменить подтверждение',
  'Try again': 'Попробовать снова',
  'Owner denied this request. Nothing was changed.':
    'Владелец отклонил запрос. Ничего не изменено.',
  'Owner confirmation was cancelled. Nothing was changed.':
    'Подтверждение отменено. Ничего не изменено.',
  'Owner confirmation expired. Start a new confirmation to try again.':
    'Срок подтверждения истёк. Начните подтверждение заново.',
  'Credential value is required.': 'Введите значение учётных данных.',
  'The credential was saved.': 'Учётные данные сохранены.',
  'The credential store could not save the value. Request a new confirmation and try again.':
    'Хранилище не сохранило значение. Запросите подтверждение заново.',
  'Settings saved.': 'Настройки сохранены.',
  'Memory initialized and verified.': 'Память инициализирована и проверена.',
  'Memory was not initialized. Your draft was kept; review the cause and request a new confirmation.':
    'Память не инициализирована. Черновик сохранён; проверьте причину и запросите подтверждение заново.',
  'Local backup queued. It will publish when the remote is available.':
    'Локальная копия поставлена в очередь и опубликуется, когда remote станет доступен.',
  'Remote check completed.': 'Проверка remote завершена.',
  'Restore retry completed.': 'Повторное восстановление завершено.',
  'Remote check is running…': 'Проверка remote выполняется…',
  'Local backup is queued…': 'Локальная копия ставится в очередь…',
  'Restore retry is running…': 'Повторное восстановление выполняется…',
  'Settings could not be saved. Your draft was kept.': 'Настройки не сохранены. Черновик сохранён.',
  'The repository is not reachable yet. Check the remote and try again.':
    'Репозиторий пока недоступен. Проверьте remote и повторите.',
  'Existing memory on other PCs is not merged automatically.':
    'Существующая память других ПК не объединяется автоматически.',
  'Target PC': 'Целевой ПК',
  'Settings revision': 'Ревизия настроек',
  'Credential kind': 'Тип учётных данных',
  'Credential mode': 'Режим учётных данных',
  'Write-only credential': 'Учётные данные только для записи',
  'Enter a credential': 'Введите учётные данные',
  'Masked input is never shown after saving.':
    'Введённое значение не показывается после сохранения.',
  'Standalone local settings do not require owner approval.':
    'Локальным настройкам не требуется подтверждение владельца.',
  'Saving or replacing a cluster credential requires owner approval.':
    'Сохранение или замена кластерных учётных данных требует одобрения владельца.',
  Unavailable: 'Недоступно',
  Checking: 'Проверка',
  Ready: 'Готово',
}

function format(template: string, params?: Readonly<Record<string, unknown>>): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (match, key: string) =>
    key in params ? String(params[key]) : match,
  )
}

export function registerLocale(
  ctx: { effect(callback: () => unknown, label?: string): unknown },
  locale: LocaleFace | undefined,
): Translate {
  const dictionaries: Record<string, Record<string, string>> = { en: { ...EN }, ru: { ...RU } }
  if (locale !== undefined) {
    ctx.effect(() => locale.register(NS, 'en', dictionaries.en ?? {}))
    ctx.effect(() => locale.register(NS, 'ru', dictionaries.ru ?? {}))
  }
  return (key, params) => {
    const template = dictionaries.en?.[key] ?? key
    return format(template, params)
  }
}
