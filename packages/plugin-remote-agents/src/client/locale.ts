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
  Online: 'На связи',
  online: 'на связи',
  Checking: 'Проверка',
  'Checking…': 'Проверка…',
  checking: 'проверка',
  Offline: 'Не в сети',
  offline: 'не в сети',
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
  voter: 'участник',
  worker: 'исполнитель',
  both: 'участник и исполнитель',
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
  Participant: 'Участник',
  Worker: 'Исполнитель',
  'Participant and worker': 'Участник и исполнитель',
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
  'Revoke owner device {label}?': 'Удалить ключ подтверждения {label}?',
  'Owner device removed.': 'Ключ подтверждения удалён.',
  'Pairing invitation created. Share it with the joining PC.':
    'Приглашение для сопряжения создано. Передайте его подключаемому ПК.',
  'Enter the code shown on the joining PC': 'Введите код, показанный на подключаемом ПК',
  'Pairing confirmation recorded.': 'Подтверждение сопряжения записано.',
  'Deny pairing request from {node}?': 'Отклонить запрос на сопряжение от {node}?',
  'Pairing request from {node} denied.': 'Запрос на сопряжение от {node} отклонён.',
  'Joined the trusted PC.': 'Подключение к доверенному ПК выполнено.',
  'Revoke paired PC {node}?': 'Отключить ПК {node} от сети?',
  'Node {node} revoked.': 'ПК {node} отключён от сети.',
  'Role for {node} is already {role}.': 'Роль для {node} уже {role}.',
  'Change role of {node} from {current} to {target}? The trusted nodes receive the change only after owner verification.':
    'Изменить роль {node} с {current} на {target}? Доверенные ПК получат изменение только после подтверждения владельца.',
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
  Overview: 'Обзор',
  Computers: 'Компьютеры',
  'Keys and access': 'Ключи и доступ',
  PC: 'ПК',
  PCs: 'ПК',
  'Local PC': 'локальный',
  'Keeps network trust and takes part in leader election.':
    'Хранит доверие сети и участвует в выборе лидера.',
  'Runs sessions and shares its Workspaces.': 'Запускает сессии и отдаёт свои Workspaces.',
  'Keeps network trust and runs sessions.': 'Хранит доверие сети и выполняет задачи.',
  'Your personal network of computers. Connect a second PC to work with its sessions and files without switching computers.':
    'Ваша личная сеть компьютеров. Подключите второй ПК, чтобы работать с его сессиями и файлами, не переключая компьютер.',
  'Network is running': 'Сеть работает',
  'Network is not set up': 'Сеть не настроена',
  'Network setup': 'Настройка сети',
  'Network ready': 'Сеть готова',
  'One step left': 'Остался один шаг',
  'Network has {count} PCs': 'В сети {count} ПК',
  'Your network is already created on this PC. Connect a second computer to use its sessions and Workspaces here.':
    'Сеть уже создана на этом ПК. Подключите второй компьютер, чтобы работать с его сессиями и Workspaces.',
  'Open sessions and Workspaces of other PCs without switching computers.':
    'Открывайте сессии и Workspaces других ПК, не переключая компьютер.',
  'Network created on this PC': 'Сеть создана на этом ПК',
  'Confirmation key added': 'Ключ подтверждения добавлен',
  'Connect a second PC': 'Подключите второй ПК',
  'Add confirmation key': 'Добавить ключ подтверждения',
  'Connect PC': 'Подключить ПК',
  'Connect another PC': 'Подключить ещё один ПК',
  'Show paired PCs in Workspaces': 'Показывать связанные ПК в Workspaces',
  'Paired PCs and their workspaces appear in the sidebar above your local workspaces. The local tree stays unchanged.':
    'Связанные ПК и их Workspaces появятся в боковой панели над вашими. Локальное дерево останется прежним.',
  'Action confirmation': 'Подтверждение действий',
  'Confirmation keys approve connecting and disconnecting PCs, role changes and other owner actions.':
    'Ключи подтверждают подключение и отключение ПК, смену ролей и другие действия владельца.',
  'Manage keys': 'Управлять ключами',
  'Create a new network': 'Создать новую сеть',
  'Create the first network on this PC. Other PCs on this LAN can find it and ask to join from their own Settings page.':
    'Создайте первую сеть на этом ПК. Другие ПК в локальной сети смогут найти её и запросить подключение на своей странице настроек.',
  'Key name (optional)': 'Название ключа (необязательно)',
  'Key name': 'Название ключа',
  'For example, Windows Hello on this PC': 'Например, Windows Hello на этом ПК',
  'For example, YubiKey 5': 'Например, YubiKey 5',
  'Role of this PC': 'Роль этого ПК',
  'Create network with confirmation key': 'Создать сеть с ключом подтверждения',
  'A browser page will open to confirm the action with Windows Hello or a hardware key.':
    'Откроется страница в браузере для подтверждения действия через Windows Hello или аппаратный ключ.',
  'Join a network': 'Подключиться к сети',
  'Connect this PC to a network': 'Подключить этот ПК к сети',
  'Find a trusted PC on this LAN and ask to join. Files and sessions stay on this PC.':
    'Найдите доверенный ПК в локальной сети и запросите подключение. Файлы и сессии останутся на этом ПК.',
  'Connect this PC': 'Подключить этот ПК',
  'Network created with a confirmation key.': 'Сеть создана. Ключ подтверждения добавлен.',
  'Confirmation key added.': 'Ключ подтверждения добавлен.',
  'PC approved and added to the network.': 'ПК одобрен и добавлен в сеть.',
  'Confirmation key removed.': 'Ключ подтверждения удалён.',
  'Remote agents sections': 'Разделы удалённых агентов',
  'Computers in the network': 'Компьютеры в сети',
  'These PCs are on your network. Their roles decide what each PC does.':
    'ПК в вашей сети. Роль определяет, что делает каждый ПК.',
  Leader: 'Лидер',
  'Join request': 'Запрос на подключение',
  'New PC': 'Новый ПК',
  'Unnamed PC': 'ПК без имени',
  Disconnect: 'Отключить',
  'What should this PC do on the network? The change is confirmed by a confirmation key.':
    'Что этот ПК делает в сети? Изменение подтверждается ключом подтверждения.',
  Save: 'Сохранить',
  'Only this PC so far': 'Пока только этот ПК',
  'Connect a second computer to work with its sessions and files.':
    'Подключите второй компьютер, чтобы работать с его сессиями и файлами.',
  'Confirmation keys': 'Ключи подтверждения',
  'Use them to confirm connecting and disconnecting PCs, role changes and other owner actions. The private key stays in Windows Hello or a hardware security key.':
    'Ими вы подтверждаете подключение и отключение ПК, смену ролей и другие действия владельца. Закрытый ключ остаётся в Windows Hello или на аппаратном ключе.',
  'Add key': 'Добавить ключ',
  'No confirmation keys yet': 'Ключей подтверждения пока нет',
  'Unnamed key': 'Ключ без названия',
  Primary: 'Основной',
  'Make primary': 'Сделать основным',
  Remove: 'Удалить',
  'If you lose every confirmation key, remote recovery is not possible. You will need to reset locally on each PC or restore a verified backup.':
    'Если потерять все ключи подтверждения, восстановить доступ удалённо не получится. Понадобится локальный сброс на каждом ПК или восстановление из заранее сохранённой копии.',
  Advanced: 'Дополнительно',
  'Technical data, manual invitation and reset. You do not need this for everyday use.':
    'Технические данные, ручное приглашение и сброс. Для повседневной работы это не нужно.',
  'Technical data': 'Технические данные',
  'This PC ID': 'ID этого ПК',
  'Cluster ID': 'ID кластера',
  Fingerprint: 'Отпечаток',
  'Confirmation page': 'Страница подтверждения',
  'Disconnecting and resetting': 'Отключение и сброс',
  'Disable cluster setup on this PC': 'Отключить настройку кластера на этом ПК',
  'This PC leaves the network. Sessions and files stay in place.':
    'ПК выйдет из сети. Сессии и файлы останутся на месте.',
  'You will need to create the network and add keys again.':
    'Понадобится заново создать сеть и добавить ключи.',
  'Connect a new PC': 'Подключить новый ПК',
  'Four short steps. The code and confirmation protect your network from unknown PCs.':
    'Четыре коротких шага. Код и подтверждение защищают сеть от чужого ПК.',
  'Connection steps': 'Шаги подключения',
  'Open settings on it': 'Откройте настройки на нём',
  'Check code': 'Сверьте код',
  'It must match': 'Он должен совпадать',
  Confirmation: 'Подтверждение',
  'Windows Hello or key': 'Windows Hello или ключ',
  'PC is on your network': 'ПК в вашей сети',
  'Already on the network': 'Уже в сети',
  'Will join the network': 'Подключается к сети',
  'Open settings on the new PC': 'Откройте настройки на новом ПК',
  'On the new PC open the same section and click “Connect this PC”. Then choose this computer in the list.':
    'На новом ПК откройте тот же раздел и нажмите «Подключить этот ПК». Затем выберите в списке этот компьютер.',
  Settings: 'Настройки',
  'I have opened it on the new PC': 'Я открыл на новом ПК',
  'Check the code on both PCs': 'Сверьте код на двух ПК',
  'The new PC shows the same code. Confirm only if all digits match.':
    'На новом ПК показан такой же код. Подтверждайте, только если все цифры совпадают.',
  'The trusted PC shows the same code. Confirm only if all digits match.':
    'На доверенном ПК показан такой же код. Подтверждайте, только если все цифры совпадают.',
  'Confirmation code: {code}': 'Код подтверждения: {code}',
  'Waiting for a join request from the new PC…': 'Ожидаем запрос от нового ПК…',
  'Waiting for the matching code…': 'Ожидаем код подтверждения…',
  'The code was confirmed on the new PC.': 'Код подтверждён на новом ПК.',
  'Waiting for the new PC to confirm the code.': 'Ожидаем подтверждение кода на новом ПК.',
  'The code is valid for 10 minutes. If the code differs on the new PC, go back.':
    'Код действует 10 минут. Если на новом ПК другой код, вернитесь на шаг назад.',
  Back: 'Назад',
  'Code matches': 'Код совпадает',
  'Confirm that it is you': 'Подтвердите, что это вы',
  'A browser page will open. Confirm with Windows Hello or a hardware key so nobody else can connect a PC to your network.':
    'Откроется страница владельца в браузере. Подтвердите действие через Windows Hello или аппаратный ключ — так никто чужой не подключит ПК к вашей сети.',
  'Primary confirmation key': 'Основной ключ подтверждения',
  'Confirmation key': 'Ключ подтверждения',
  'Confirm with a key': 'Подтвердить ключом',
  'PC connected': 'ПК подключён',
  'The new PC is now on your network. Its workspaces and sessions are already available in Workspaces.':
    'Новый ПК теперь в вашей сети. Его Workspaces и сессии уже доступны.',
  'Go to Computers': 'К списку компьютеров',
  'Find a trusted PC on this LAN and ask to join. Discovery only lists PCs and does not grant trust by itself.':
    'Найдите доверенный ПК в локальной сети и запросите подключение. Обнаружение только показывает ПК и само по себе не выдаёт доверие.',
  'Choose a trusted PC': 'Выберите доверенный ПК',
  'It must be on the same local network and already set up.':
    'Он должен быть в той же локальной сети и уже настроен.',
  'Trusted PC on this LAN': 'Доверенный ПК в локальной сети',
  Connect: 'Подключиться',
  'No joinable network found yet': 'Пока не найдено сетей для подключения',
  'Make sure the trusted PC is on and on the same network.':
    'Убедитесь, что доверенный ПК включён и находится в той же сети.',
  'Search again': 'Искать снова',
  'Trusted PC': 'Доверенный ПК',
  'Find on this LAN': 'Найти в локальной сети',
  Approval: 'Одобрение',
  'On the trusted PC': 'На доверенном ПК',
  'Preparing the matching code…': 'Подготовка кода подтверждения…',
  'Waiting for approval': 'Ожидание одобрения',
  'Waiting for approval on {pc}…': 'Ожидание одобрения на {pc}…',
  'The trusted PC will ask you to confirm the code.': 'Доверенный ПК запросит подтверждение кода.',
  'Connecting to the network': 'Подключение к сети',
  'Connection declined': 'Подключение отклонено',
  'Connection failed': 'Не удалось подключиться',
  'Request expired': 'Запрос истёк',
  'The join request is no longer active. Check the code on the new PC again.':
    'Запрос на подключение больше не активен. Сверьте код на новом ПК ещё раз.',
  'PC connected to the network': 'ПК подключён к сети',
  'This PC is now on the network. Its workspaces and sessions are available in Workspaces.':
    'Этот ПК теперь в сети. Его Workspaces и сессии доступны.',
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
