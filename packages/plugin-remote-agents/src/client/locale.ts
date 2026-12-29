export const NS = 'dsh-studio-remote-agents'

export type Translate = (key: string, params?: Record<string, unknown>) => string

export interface LocaleFace {
  register(ns: string, locale: string, dict: Record<string, string>): () => void
  bind(ns: string): Translate
}

export const RU: Readonly<Record<string, string>> = {
  'Remote subordinary agents': 'Удалённые подчинённые агенты',
  'Lead agent': 'Ведущий агент',
  'PC: {node}': 'ПК: {node}',
  'Task: {task}': 'Задача: {task}',
  'Waiting for owner approval or answer': 'Ожидает подтверждения или ответа владельца',
  'no contact yet': 'контакта ещё не было',
  Online: 'Онлайн',
  online: 'онлайн',
  Checking: 'Проверка',
  'Checking…': 'Проверка…',
  checking: 'проверка',
  Offline: 'Офлайн',
  offline: 'офлайн',
  'Needs you': 'Нужно ваше действие',
  Running: 'Выполняется',
  Archived: 'В архиве',
  Done: 'Готово',
  leader: 'лидер',
  lead: 'ведущий',
  helper: 'помощник',
  configured: 'настроено',
  'enabled-unconfigured': 'включено, не настроено',
  disabled: 'отключено',
  voter: 'избиратель',
  worker: 'исполнитель',
  both: 'избиратель и исполнитель',
  running: 'выполняется',
  stopped: 'остановлено',
  unavailable: 'недоступно',
  '{status} · last contact {time}': '{status} · последний контакт {time}',
  '{label}: {status}': '{label}: {status}',
  '{label}: {status} · last contact {time}': '{label}: {status} · последний контакт {time}',
  'Shows paired PCs above local workspaces with status lamps, their workspaces and remote sessions. The native Local Workspaces tree stays unchanged.':
    'Показывает сопряжённые ПК над локальными рабочими областями с лампочками состояния, их рабочие области и удалённые сессии. Нативное дерево локальных Workspaces остаётся без изменений.',
  '{label} workspaces': 'Рабочие области {label}',
  'No workspaces reported': 'Рабочие области не найдены',
  'PC offline · last contact {time}': 'ПК офлайн · последний контакт {time}',
  'Offline · last known tree · {time}': 'Офлайн · последнее известное дерево · {time}',
  'No sessions': 'Нет сессий',
  Workspaces: 'Рабочие области',
  'New Session': 'Новая сессия',
  'Add workspace': 'Добавить рабочую область',
  'Search workspaces and sessions': 'Поиск по рабочим областям и сессиям',
  'local Workspaces action failed': 'не удалось выполнить локальное действие Workspaces',
  'Remote Agents: {error} · local Workspaces unavailable in the override':
    'Удалённые агенты: {error} · локальные Workspaces недоступны в переопределении',
  'Catalog refresh failed: {error}': 'Не удалось обновить каталог: {error}',
  '{node}: {message}': '{node}: {message}',
  'No paired PCs yet': 'Спаренных ПК пока нет',
  'Loading PCs…': 'Загрузка ПК…',
  'Remote Agents is not configured': 'Удалённые агенты не настроены',
  Local: 'Локально',
  native: 'стандартный',
  'Toggle workspace {title}': 'Свернуть или развернуть рабочую область {title}',
  'New Session in this workspace': 'Новая сессия в этой рабочей области',
  'New Session in {title}': 'Новая сессия в {title}',
  'Edit workspace': 'Изменить рабочую область',
  'Edit workspace {title}': 'Изменить рабочую область {title}',
  'Delete workspace': 'Удалить рабочую область',
  'Delete workspace "{title}"?': 'Удалить рабочую область «{title}»?',
  'Unarchive session': 'Вернуть сессию из архива',
  'Unarchive {title}': 'Вернуть из архива {title}',
  'Unpin session': 'Открепить сессию',
  'Pin session': 'Закрепить сессию',
  'Unpin {title}': 'Открепить {title}',
  'Pin {title}': 'Закрепить {title}',
  'Archive session': 'Архивировать сессию',
  'Archive {title}': 'Архивировать {title}',
  'Expand Workspaces': 'Развернуть Workspaces',
  Open: 'Открыть',
  Rename: 'Переименовать',
  'Rename session': 'Переименовать сессию',
  'Rename workspace': 'Переименовать рабочую область',
  Delete: 'Удалить',
  'Save name': 'Сохранить имя',
  Cancel: 'Отмена',
  'Session name': 'Имя сессии',
  'Workspace name': 'Имя рабочей области',
  'Unsupported local Workspaces action':
    'Локальное действие Workspaces не поддерживается текущим DSH host',
  'Rename failed': 'Не удалось переименовать',
  'Action menu': 'Меню действий',
  Retry: 'Повторить',
  Question: 'Вопрос',
  'The session asked a question without structured details.':
    'Сессия задала вопрос без структурированных деталей.',
  'Your answer': 'Ваш ответ',
  'Answer to {question}': 'Ответ на {question}',
  'Submit answer': 'Отправить ответ',
  'Remote answers may require owner verification on this PC.':
    'Удалённые ответы могут требовать подтверждения владельца на этом ПК.',
  You: 'Вы',
  Assistant: 'Ассистент',
  'Loading history…': 'Загрузка истории…',
  'Load earlier history': 'Загрузить более раннюю историю',
  'Loading earlier history…': 'Загрузка более ранней истории…',
  'Last known': 'Последнее известное',
  'No events in this session yet.': 'В этой сессии пока нет событий.',
  'Owner verification: {error}': 'Подтверждение владельца: {error}',
  'Message the remote session': 'Написать в удалённую сессию',
  'Offline — history is read-only': 'Офлайн — история только для чтения',
  'This session cannot accept messages': 'Эта сессия не принимает сообщения',
  Send: 'Отправить',
  'Workspace: {title}': 'Рабочая область: {title}',
  unassigned: 'не назначена',
  Environment: 'Окружение',
  Subagents: 'Субагенты',
  'Waiting for you': 'Ожидает вас',
  None: 'Нет',
  'No subagents': 'Нет субагентов',
  'Approval needed: {tool}': 'Требуется подтверждение: {tool}',
  Allow: 'Разрешить',
  Deny: 'Запретить',
  'Decided as the local owner UI on this PC.':
    'Решение принято локальным интерфейсом владельца на этом ПК.',
  'Opens this PC’s loopback owner page for user verification.':
    'Откроет loopback-страницу владельца на этом ПК для проверки пользователя.',
  'Return to conversation': 'Вернуться к разговору',
  'Return to previous session': 'Вернуться к предыдущей сессии',
  'Remote session': 'Удалённая сессия',
  '{node} is offline — showing the last loaded history as read-only. Sending and decisions are disabled. Drafts are preserved and not auto-sent. Select Retry to reconnect.':
    '{node} офлайн — показана последняя загруженная история только для чтения. Отправка и решения недоступны. Черновики сохранены и не отправляются автоматически. Нажмите «Повторить», чтобы переподключиться.',
  'Waiting for owner verification ({label}) in the system browser.':
    'Ожидание подтверждения владельца ({label}) в системном браузере.',
  'Open owner verification page': 'Открыть страницу подтверждения владельца',
  '. The decision applies only after the waiting PC confirms it.':
    '. Решение применится только после подтверждения ожидающим ПК.',
  'Select a remote session in Workspaces.': 'Выберите удалённую сессию в Workspaces.',
  'Remote session history': 'История удалённой сессии',
  'Session panel': 'Панель сессии',
  Stop: 'Остановить',
  'Stop accepted.': 'Остановка принята.',
  'Stop refused{detail}': 'Остановка отклонена{detail}',
  'Stop outcome unknown; retry reuses this request id{detail}':
    'Результат остановки неизвестен; повтор использует этот же request id{detail}',
  'Stop outcome unknown; retry reuses this request id: {message}':
    'Результат остановки неизвестен; повтор использует этот же request id: {message}',
  'Send refused{detail}': 'Отправка отклонена{detail}',
  'Send outcome unknown; retry reuses this request id{detail}':
    'Результат отправки неизвестен; повтор использует этот же request id{detail}',
  'Send {outcome}{detail}': 'Отправка: {outcome}{detail}',
  'Send outcome unknown; retry reuses this request id: {message}':
    'Результат отправки неизвестен; повтор использует этот же request id: {message}',
  'No enrolled owner device on this PC; enroll one in Remote agents settings.':
    'На этом ПК нет зарегистрированного устройства владельца; добавьте его в настройках «Удалённые агенты».',
  'No enrolled owner device on this PC': 'На этом ПК нет зарегистрированного устройства владельца',
  'system browser is not available': 'системный браузер недоступен',
  'the system browser could not open the owner verification page':
    'системный браузер не смог открыть страницу подтверждения владельца',
  'owner verification returned no proof': 'подтверждение владельца не вернуло proof',
  'decision failed': 'не удалось принять решение',
  'session address no longer matches the selected PC, profile or instance':
    'адрес сессии больше не соответствует выбранному ПК, профилю или экземпляру',
  'read failed': 'не удалось прочитать',
  'send failed': 'не удалось отправить',
  'stop failed': 'не удалось остановить',
  tool: 'инструмент',
  'Needs approval': 'Нужно подтверждение',
  'Remote agents': 'Удалённые агенты',
  "Paired PCs elect a leader and expose their real workspaces and sessions inside Workspaces. Remote actions require an owner device verified by this PC's loopback owner page.":
    'Спаренные ПК выбирают лидера и показывают свои реальные рабочие области и сессии внутри Workspaces. Для удалённых действий нужно устройство владельца, подтверждённое loopback-страницей этого ПК.',
  'Working…': 'Выполняется…',
  'This PC': 'Этот ПК',
  'Activation:': 'Активация:',
  'Node:': 'Узел:',
  'Role:': 'Роль:',
  'Leader:': 'Лидер:',
  'Cluster:': 'Кластер:',
  'Fingerprint:': 'Отпечаток:',
  'not configured': 'не настроено',
  'Loopback owner page:': 'Loopback-страница владельца:',
  'Owner verification unavailable: {code} — {message}':
    'Подтверждение владельца недоступно: {code} — {message}',
  'Disable cluster setup': 'Отключить настройку кластера',
  'Reset local trust': 'Сбросить локальное доверие',
  'Workspaces integration': 'Интеграция с Workspaces',
  'Shows remote PCs, their real workspaces and sessions, and Local workspaces in a plugin-owned Workspaces region. Off by default while local Workspaces parity is being verified; disabling it returns the native Workspaces region immediately.':
    'Показывает удалённые ПК, их реальные рабочие области и сессии, а также локальные рабочие области в собственном регионе Workspaces. По умолчанию выключено, пока проверяется паритет с локальными Workspaces; отключение сразу возвращает стандартный регион Workspaces.',
  'Enable Workspaces integration (experimental)':
    'Включить интеграцию с Workspaces (экспериментально)',
  'Owner devices': 'Устройства владельца',
  'The private key stays in the platform authenticator or hardware security key. Only the public key and credential metadata are stored.':
    'Закрытый ключ остаётся в платформенном аутентификаторе или аппаратном ключе. Хранятся только открытый ключ и метаданные учётных данных.',
  'No owner device is enrolled on this cluster.':
    'В этом кластере нет зарегистрированных устройств владельца.',
  'preferred signer · ': 'предпочтительный подписант · ',
  'added {time}': 'добавлено {time}',
  'Use for signing': 'Использовать для подписи',
  Revoke: 'Отозвать',
  'The last owner device cannot be removed through this surface':
    'Последнее устройство владельца нельзя удалить через этот интерфейс',
  'Owner device label (optional)': 'Название устройства владельца (необязательно)',
  'Owner device label': 'Название устройства владельца',
  'This PC role': 'Роль этого ПК',
  Voter: 'Избиратель',
  Worker: 'Исполнитель',
  'Voter and worker': 'Избиратель и исполнитель',
  'Paired only': 'Только спарен',
  'Role for {node}': 'Роль для {node}',
  'Change role': 'Изменить роль',
  'Configure cluster with this owner device': 'Настроить кластер с этим устройством владельца',
  'Configure as an additional member': 'Настроить как дополнительного участника',
  'Move section up': 'Переместить секцию вверх',
  'Move section down': 'Переместить секцию вниз',
  'Matching code: {code}. Enter it on the trusted PC, confirm it there, then click Join PC again.':
    'Код подтверждения: {code}. Введите его на доверенном ПК, подтвердите там, затем снова нажмите «Присоединиться к ПК».',
  'This PC joined the cluster as an additional member. Owner trust comes from the replicated cluster.':
    'Этот ПК присоединился к кластеру как дополнительный участник. Доверие владельцев получено из реплицированного кластера.',
  'Enroll owner device': 'Зарегистрировать устройство владельца',
  'Owner trust is configured but no trusted owner device is available on this PC.':
    'Доверие владельцев настроено, но на этом ПК нет доверенного устройства владельца.',
  Pairing: 'Сопряжение',
  'Create pairing invitation': 'Создать приглашение для сопряжения',
  'Share the invitation JSON with the joining PC.': 'Передайте JSON приглашения подключаемому ПК.',
  'Pairing invitation JSON': 'JSON приглашения для сопряжения',
  'Joining PC {node} · invitation {id}': 'Подключаемый ПК {node} · приглашение {id}',
  'code {code}': 'код {code}',
  'Confirmation code for {node}': 'Код подтверждения для {node}',
  'Matching code': 'Совпадающий код',
  'Confirm matching code': 'Подтвердить совпадающий код',
  'Discovered PCs': 'Найденные ПК',
  'No unpaired PCs discovered on the LAN. Discovery only offers candidates and never enrolls them.':
    'В локальной сети нет неспаренных ПК. Обнаружение только предлагает кандидатов и не добавляет их автоматически.',
  'last seen {time}': 'последний раз виден {time}',
  'Configure this PC before creating a pairing invitation.':
    'Настройте этот ПК перед созданием приглашения для сопряжения.',
  'Join another PC': 'Подключиться к другому ПК',
  'Paste an invitation from a trusted PC and enter the matching code.':
    'Вставьте приглашение от доверенного ПК и введите совпадающий код.',
  'Invitation JSON to join': 'JSON приглашения для подключения',
  'Invitation JSON': 'JSON приглашения',
  'Inviting PC node id': 'ID узла приглашающего ПК',
  'Invitation id': 'ID приглашения',
  'Joining code': 'Код подключения',
  'Join PC': 'Подключить ПК',
  'Trusted PCs': 'Доверенные ПК',
  'No paired PCs yet.': 'Спаренных ПК пока нет.',
  'Local first-owner reset limit': 'Ограничение сброса первого владельца',
  'Losing every trusted owner device has no remote recovery. Reset each voter locally and bootstrap again, or restore a verified pre-loss backup.':
    'При потере всех доверенных устройств владельца удалённое восстановление невозможно. Сбросьте каждого избирателя локально и выполните начальную настройку заново или восстановите проверенную резервную копию.',
  'No trusted owner device is available to prove this action':
    'Нет доверенного устройства владельца для подтверждения этого действия',
  'registration returned no credential': 'регистрация не вернула учётные данные',
  'Cluster configured with owner device {id}.': 'Кластер настроен с устройством владельца {id}.',
  'Owner device {id} added.': 'Устройство владельца {id} добавлено.',
  'Revoke owner device {label}?': 'Отозвать устройство владельца {label}?',
  'Owner device removed.': 'Устройство владельца удалено.',
  'Pairing invitation created. Share it with the joining PC.':
    'Приглашение для сопряжения создано. Передайте его подключаемому ПК.',
  'Enter the code shown on the joining PC': 'Введите код, показанный на подключаемом ПК',
  'Pairing confirmation recorded.': 'Подтверждение сопряжения записано.',
  'Deny pairing request from {node}?': 'Отклонить запрос на сопряжение от {node}?',
  'Pairing request from {node} denied.': 'Запрос на сопряжение от {node} отклонён.',
  'Joined the trusted PC.': 'Подключение к доверенному ПК выполнено.',
  'Revoke paired PC {node}?': 'Отозвать спаренный ПК {node}?',
  'Node {node} revoked.': 'Узел {node} отозван.',
  'Role for {node} is already {role}.': 'Роль для {node} уже {role}.',
  'Change role of {node} from {current} to {target}? The trusted nodes receive the change only after owner verification.':
    'Изменить роль {node} с {current} на {target}? Доверенные узлы получат изменение только после подтверждения владельца.',
  'Role for {node} updated to {role}.': 'Роль для {node} обновлена до {role}.',
  'Disable cluster setup on this PC?': 'Отключить настройку кластера на этом ПК?',
  'Cluster setup disabled.': 'Настройка кластера отключена.',
  'Reset local cluster trust? This backs up local cluster files and requires fresh bootstrap.':
    'Сбросить локальное доверие кластера? Локальные файлы кластера будут сохранены в резервную копию, а для продолжения потребуется новая начальная настройка.',
  'Local cluster state reset. Configure again with a fresh owner device.':
    'Локальное состояние кластера сброшено. Настройте кластер заново с новым устройством владельца.',
  'Create a cluster on this PC': 'Создать кластер на этом ПК',
  'Create the first cluster with this PC’s owner device. Other PCs on this LAN can then find this PC and request to join from their own Settings page.':
    'Создайте первый кластер с устройством владельца этого ПК. После этого другие ПК в локальной сети смогут найти этот ПК и запросить подключение на своей странице настроек.',
  'Create cluster with this owner device': 'Создать кластер с этим устройством владельца',
  'Join a cluster on this LAN': 'Подключиться к кластеру в локальной сети',
  'Find a trusted PC on this LAN. Discovery only lists join targets and never enrolls this PC or grants trust.':
    'Найдите доверенный ПК в локальной сети. Обнаружение только показывает цели для подключения и никогда не добавляет этот ПК и не выдаёт доверие.',
  'Searching…': 'Поиск…',
  'Find clusters on this LAN': 'Найти кластеры в локальной сети',
  'Stop searching': 'Остановить поиск',
  'Looking for clusters on this LAN…': 'Поиск кластеров в локальной сети…',
  'No joinable cluster found on this LAN yet.':
    'В локальной сети пока не найден кластер для подключения.',
  'Request to join {pc}': 'Запросить подключение к {pc}',
  'Request to join': 'Запросить подключение',
  'Joining PC {pc}': 'Подключение к ПК {pc}',
  'Matching code on this PC:': 'Совпадающий код на этом ПК:',
  'Compare this code with the trusted PC, then confirm it on both PCs.':
    'Сравните этот код с кодом на доверенном ПК и подтвердите его на обоих ПК.',
  'Confirm this code': 'Подтвердить этот код',
  'Waiting for approval on the trusted PC…': 'Ожидание одобрения на доверенном ПК…',
  'Cluster parameters received. Syncing membership and owner trust…':
    'Параметры кластера получены. Синхронизация состава и доверия владельцев…',
  'The trusted PC denied this join request.': 'Доверенный ПК отклонил этот запрос на подключение.',
  'Find clusters and retry': 'Найти кластеры и повторить',
  'The join request expired. Start a new request.':
    'Запрос на подключение истёк. Начните новый запрос.',
  'Join failed: {message}': 'Не удалось подключиться: {message}',
  'unknown error': 'неизвестная ошибка',
  'Looking for clusters on this LAN. Only discovered join targets are listed; discovery grants no trust.':
    'Поиск кластеров в локальной сети. Показаны только найденные цели подключения; обнаружение не выдаёт доверие.',
  'Join request sent. Compare and confirm the matching code on this PC.':
    'Запрос на подключение отправлен. Сравните и подтвердите совпадающий код на этом ПК.',
  'Code confirmed. Waiting for approval on the trusted PC.':
    'Код подтверждён. Ожидание одобрения на доверенном ПК.',
  'Discovery restarted. Choose the trusted PC and request to join again.':
    'Поиск перезапущен. Выберите доверенный ПК и снова запросите подключение.',
  'Join request canceled.': 'Запрос на подключение отменён.',
  'The matching code is not available yet': 'Совпадающий код пока недоступен',
  'PC {node} approved and added as a worker.': 'ПК {node} одобрен и добавлен как исполнитель.',
  'Creating the cluster above enrolls this PC as the first owner device.':
    'Создание кластера выше регистрирует этот ПК как первое устройство владельца.',
  'Join requests': 'Запросы на подключение',
  'Other PCs on this LAN can find this PC under Settings → Remote agents → Join a cluster. Approve a pending request after checking the matching code shown on both PCs.':
    'Другие ПК в локальной сети могут найти этот ПК в разделе «Настройки → Удалённые агенты → Подключиться к кластеру». Одобряйте ожидающий запрос после проверки совпадающего кода, показанного на обоих ПК.',
  'No PCs are waiting to join this cluster.': 'Нет ПК, ожидающих подключения к этому кластеру.',
  'Joining PC {node}': 'Подключаемый ПК {node}',
  'Code confirmed on the joining PC': 'Код подтверждён на подключаемом ПК',
  'Waiting for the joining PC to confirm the code':
    'Ожидание подтверждения кода на подключаемом ПК',
  'Approve PC': 'Одобрить ПК',
  'PC {node} admission is awaiting cluster quorum confirmation.':
    'Принятие ПК {node} ожидает подтверждения кворума кластера.',
  'Advanced: manual pairing invitation': 'Дополнительно: ручное приглашение для сопряжения',
  'Fallback only: configure as an additional member without using LAN discovery.':
    'Только запасной вариант: настроить как дополнительного участника без обнаружения в локальной сети.',
  'This PC joined the cluster.': 'Этот ПК подключился к кластеру.',
  'This PC was revoked from the cluster.': 'Этот ПК был отозван из кластера.',
  'Retry join': 'Повторить подключение',
  'Retrying join provisioning…': 'Повторное получение параметров подключения…',
  'Remote PC is offline; history is read-only. Reconnect to continue.':
    'Удалённый ПК недоступен; история только для чтения. Подключитесь, чтобы продолжить.',
  'Prompt text is required': 'Введите текст сообщения',
  'The owning PC does not advertise {capability} for this session.':
    'Удалённый ПК не поддерживает {capability} для этой сессии.',
  'Cloud workspace on {pc}: {workspace}': 'Облачная рабочая область на {pc}: {workspace}',
  'Remote workspace {workspace} on {pc}': 'Удалённая рабочая область {workspace} на {pc}',
  'Reorder {label} with Alt+Arrow Up or Down':
    'Переместить {label} сочетанием Alt+Стрелка вверх или вниз',
  'Native Workspaces adapter is incompatible with this DSH version; local Workspaces remain available.':
    'Нативный адаптер Workspaces несовместим с этой версией DSH; локальные Workspaces остаются доступны.',
  'Native Workspaces adapter failed to register; local Workspaces remain available.':
    'Не удалось зарегистрировать нативный адаптер Workspaces; локальные Workspaces остаются доступны.',
  'Native Workspaces adapter: {state}': 'Нативный адаптер Workspaces: {state}',
  'Cloud workspace on {pc}: {workspace} (offline last contact {time})':
    'Облачная рабочая область на {pc}: {workspace} (офлайн, последний контакт {time})',
}

export const EN: Readonly<Record<string, string>> = Object.fromEntries(
  Object.keys(RU).map((key) => [key, key]),
)

export const translateEn: Translate = (key, params) => {
  if (params === undefined) return key
  return key.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  )
}

export function registerLocale(
  ctx: { effect(callback: () => unknown, label?: string): unknown },
  locale: LocaleFace | undefined,
): Translate {
  let t: Translate = translateEn
  if (locale === undefined) return t
  ctx.effect(
    () => locale.register(NS, 'en', EN as Record<string, string>),
    'remote agents locale en',
  )
  ctx.effect(
    () => locale.register(NS, 'ru', RU as Record<string, string>),
    'remote agents locale ru',
  )
  t = locale.bind(NS)
  return t
}
