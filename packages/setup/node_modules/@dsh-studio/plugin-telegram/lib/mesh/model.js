import { emptyHubState, interactionKey, topicKey, } from './protocol.js';
const MAX_HISTORY = 500;
const MAX_ATTENTION = 100;
const CARD_TEXT_LIMIT = 3900;
function uniqueRecent(items, additions) {
    const next = [...items];
    for (const item of additions) {
        if (!next.includes(item))
            next.push(item);
    }
    return next.slice(-MAX_HISTORY);
}
function fit(text, limit = CARD_TEXT_LIMIT) {
    return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}
function callback(prefix, interaction) {
    return `${prefix}:${interaction.callRef}:${interaction.currentCopyId}`;
}
/** Render one question or approval card and its current inline keyboard. */
export function renderInteractionCard(interaction) {
    const marker = `[#${interaction.callRef}.${interaction.currentCopyId}]`;
    if (interaction.payload.kind === 'approval') {
        const lines = [
            '🔐 Approval required',
            `Machine: ${interaction.nodeId}`,
            `Tool: ${interaction.payload.toolName}`,
        ];
        if (interaction.payload.reason?.trim())
            lines.push(interaction.payload.reason.trim());
        lines.push('', marker);
        return {
            text: fit(lines.join('\n')),
            replyMarkup: [
                [
                    { text: 'Allow once', callback_data: `${callback('a', interaction)}:allow` },
                    { text: 'Reject', callback_data: `${callback('a', interaction)}:reject` },
                ],
            ],
        };
    }
    const questions = interaction.payload.questions;
    const lines = ['❓ Question from DSH', `Machine: ${interaction.nodeId}`];
    if (interaction.title)
        lines.push(`Session: ${interaction.title}`);
    const rows = [];
    for (const [questionIndex, question] of questions.entries()) {
        lines.push('', `${questions.length > 1 ? `${questionIndex + 1}. ` : ''}${question.header ? `${question.header}: ` : ''}${question.question}`);
        if (question.detail?.trim())
            lines.push(question.detail.trim());
        if (question.approvalIntent)
            lines.push('Approval request: review the scope. Free text is refused.');
        if (question.options.length > 0) {
            for (const [optionIndex, option] of question.options.entries()) {
                const selected = interaction.selections[String(questionIndex)]?.includes(option.label) === true;
                lines.push(`${optionIndex + 1}. ${selected ? '✅ ' : ''}${option.label}${option.description ? ` — ${option.description}` : ''}`);
                const label = `${selected ? '✅ ' : ''}${question.options.length > 1 ? `${optionIndex + 1}. ` : ''}${option.label}`;
                rows.push([
                    {
                        text: label.slice(0, 60),
                        callback_data: `${callback('mq', interaction)}:${questionIndex}:${optionIndex}`,
                    },
                ]);
            }
        }
        else {
            lines.push('Reply directly to this message with the answer.');
        }
    }
    if (questions.length > 1 || questions.some((question) => question.multiSelect)) {
        lines.push('', 'Select answers, then press Done.');
        rows.push([{ text: 'Done', callback_data: callback('md', interaction) }]);
    }
    lines.push('', marker);
    return { text: fit(lines.join('\n')), replyMarkup: rows.slice(0, 90) };
}
/** Human-readable short outcome for one question answer batch. */
export function describeAnswer(answer) {
    return answer.answers
        .map((item) => {
        const value = item.custom ?? (item.selected.length > 0 ? item.selected.join(', ') : '(no selection)');
        return value;
    })
        .join('; ');
}
function enqueue(state, item) {
    if (state.outbox.some((entry) => entry.id === item.id) ||
        state.completedOutboxIds.includes(item.id) ||
        state.boundChatId === undefined) {
        return [...state.outbox];
    }
    const stored = {
        ...item,
        chatId: state.boundChatId,
        status: 'pending',
        attempts: 0,
    };
    return [...state.outbox, stored];
}
function attentionFor(report, key) {
    const kind = report.payload.kind;
    const text = kind === 'approval'
        ? `Approval: ${report.payload.toolName}${report.payload.reason ? ` — ${report.payload.reason}` : ''}`
        : report.payload.questions.map((question) => question.question).join(' / ');
    return {
        id: `interaction:${key}`,
        kind,
        nodeId: report.nodeId,
        sessionId: report.sessionId,
        text: text.slice(0, 500),
        createdAt: report.createdAt,
    };
}
function resolveAttention(state, id) {
    return state.attention.map((item) => (item.id === id ? { ...item, resolved: true } : item));
}
function decide(state, key, decision, outcomeText) {
    const current = state.interactions[key];
    if (current === undefined || current.state !== 'open')
        return state;
    const updated = {
        ...current,
        state: 'answered',
        decision,
        outcomeText,
    };
    const item = {
        id: `outcome:${current.callRef}`,
        kind: 'edit',
        threadId: current.threadId,
        text: `✅ ${outcomeText}`,
        purpose: 'card-outcome',
        interactionKey: key,
        priority: 0,
        createdAt: current.createdAt,
    };
    return {
        ...state,
        interactions: { ...state.interactions, [key]: updated },
        attention: resolveAttention(state, `interaction:${key}`),
        outbox: enqueue(state, item),
    };
}
function optionAnswer(interaction, answers) {
    void interaction;
    return { answers: answers.map((entry) => entry.value) };
}
function directAnswer(questionId, label) {
    return { answers: [{ id: questionId, selected: [label] }] };
}
function supersededDuplicate(state, duplicate, authoritative) {
    if (duplicate.threadId === undefined)
        return [...(state.supersededTopics ?? [])];
    const threadId = duplicate.threadId;
    const existing = (state.supersededTopics ?? []).filter((topic) => !(topic.nodeId === duplicate.nodeId &&
        topic.sessionId === duplicate.sessionId &&
        topic.threadId === threadId));
    const by = authoritative?.threadId ?? duplicate.supersededByThreadId;
    const record = {
        ...duplicate,
        state: 'superseded',
        ...(by === undefined ? {} : { supersededByThreadId: by }),
    };
    return [...existing, record].sort((left, right) => left.nodeId.localeCompare(right.nodeId) ||
        left.sessionId.localeCompare(right.sessionId) ||
        (left.threadId ?? 0) - (right.threadId ?? 0));
}
/**
 * Between emergency bindings, fixed roster priority then node id and journal
 * sequence decide. Committed-before-current-reconciliation is checked first.
 */
function compareTopicOrigin(left, right) {
    return ((left.originPriority ?? Number.MAX_SAFE_INTEGER) -
        (right.originPriority ?? Number.MAX_SAFE_INTEGER) ||
        (left.originNodeId ?? '').localeCompare(right.originNodeId ?? '') ||
        (left.originSeq ?? 0) - (right.originSeq ?? 0) ||
        (left.originCommandId ?? '').localeCompare(right.originCommandId ?? ''));
}
function isConfirmedBinding(topic) {
    return topic !== undefined && topic.committed !== false;
}
function supersededAuthoritativeMap(state) {
    const map = new Map();
    for (const superseded of state.supersededTopics ?? []) {
        if (superseded.threadId === undefined)
            continue;
        const authoritative = state.topics[topicKey(superseded.nodeId, superseded.sessionId)];
        if (authoritative?.threadId !== undefined && authoritative.threadId !== superseded.threadId) {
            map.set(superseded.threadId, authoritative);
        }
    }
    return map;
}
function migratedOutboxItem(item, threadId) {
    const convert = item.kind === 'edit';
    return {
        ...item,
        threadId,
        ...(convert ? { kind: 'send', messageId: undefined } : {}),
        ...(item.status === 'sending'
            ? {
                status: 'pending',
                claimedBy: undefined,
                claimedTerm: undefined,
                claimedEpoch: undefined,
            }
            : {}),
    };
}
/**
 * Retargets pending sends and turns pending edits into fresh sends in the
 * authoritative topic. Older messages in superseded topics receive no traffic.
 */
function reconcileSupersededState(state) {
    const map = supersededAuthoritativeMap(state);
    if (map.size === 0)
        return state;
    const originalInteractions = state.interactions;
    let interactions = originalInteractions;
    const migrated = new Set();
    for (const [key, interaction] of Object.entries(originalInteractions)) {
        if (interaction.threadId === undefined)
            continue;
        const authoritative = map.get(interaction.threadId);
        if (authoritative?.threadId === undefined)
            continue;
        migrated.add(key);
        interactions = {
            ...interactions,
            [key]: {
                ...interaction,
                threadId: authoritative.threadId,
                messageId: undefined,
            },
        };
    }
    let outbox = state.outbox.map((item) => {
        if (item.allowSuperseded === true)
            return item;
        if (item.threadId !== undefined) {
            const authoritative = map.get(item.threadId);
            if (authoritative?.threadId !== undefined)
                return migratedOutboxItem(item, authoritative.threadId);
        }
        if (item.interactionKey !== undefined) {
            const interaction = originalInteractions[item.interactionKey];
            if (interaction?.threadId !== undefined) {
                const authoritative = map.get(interaction.threadId);
                if (authoritative?.threadId !== undefined)
                    return migratedOutboxItem(item, authoritative.threadId);
            }
        }
        return item;
    });
    const pendingCardKeys = new Set(outbox
        .filter((item) => item.purpose === 'card' && item.interactionKey !== undefined)
        .map((item) => item.interactionKey));
    const completed = new Set(state.completedOutboxIds);
    const additions = [];
    for (const key of migrated) {
        const original = originalInteractions[key];
        if (original === undefined ||
            original.state !== 'open' ||
            original.messageId === undefined ||
            pendingCardKeys.has(key) ||
            state.boundChatId === undefined)
            continue;
        const updated = interactions[key];
        if (updated?.threadId === undefined)
            continue;
        const card = renderInteractionCard(updated);
        const id = `card:${updated.callRef}:reconciled:${updated.threadId}`;
        if (state.outbox.some((item) => item.id === id) || completed.has(id))
            continue;
        additions.push({
            id,
            kind: 'send',
            chatId: state.boundChatId,
            threadId: updated.threadId,
            text: card.text,
            replyMarkup: card.replyMarkup,
            purpose: 'card',
            interactionKey: key,
            priority: 0,
            createdAt: updated.createdAt,
            status: 'pending',
            attempts: 0,
        });
    }
    if (additions.length > 0)
        outbox = [...outbox, ...additions];
    return { ...state, interactions, outbox };
}
function normalizeEnqueuedItem(state, item) {
    if (item.allowSuperseded === true)
        return item;
    const map = supersededAuthoritativeMap(state);
    if (map.size === 0)
        return item;
    const byThread = item.threadId === undefined ? undefined : map.get(item.threadId);
    const interaction = item.interactionKey === undefined ? undefined : state.interactions[item.interactionKey];
    const byInteraction = interaction?.threadId === undefined ? undefined : map.get(interaction.threadId);
    const authoritative = byThread ?? byInteraction;
    if (authoritative?.threadId === undefined)
        return item;
    return migratedOutboxItem(item, authoritative.threadId);
}
function bindTopic(state, incomingRaw, provisional) {
    const incoming = {
        ...incomingRaw,
        committed: provisional ? false : true,
    };
    const key = topicKey(incoming.nodeId, incoming.sessionId);
    const current = state.topics[key];
    if (current === undefined) {
        const next = { ...state, topics: { ...state.topics, [key]: incoming } };
        return incoming.threadId === undefined ? next : reconcileSupersededState(next);
    }
    if (current.threadId === undefined) {
        if (incoming.threadId !== undefined) {
            const next = {
                ...state,
                topics: { ...state.topics, [key]: incoming },
                ...(current.state === 'unknown' && incoming.state === undefined
                    ? {
                        supersededTopics: supersededDuplicate(state, { ...current, state: 'superseded' }, incoming),
                    }
                    : {}),
            };
            return reconcileSupersededState(next);
        }
        if (incoming.threadId === undefined && incoming.state !== undefined) {
            return { ...state, topics: { ...state.topics, [key]: { ...current, ...incoming } } };
        }
        return state;
    }
    if (incoming.threadId === undefined) {
        // A creating/unknown marker never displaces a bound topic.
        return state;
    }
    if (current.threadId === incoming.threadId) {
        const committed = isConfirmedBinding(current) || !provisional;
        const merged = {
            ...current,
            ...incoming,
            committed,
            ...(incoming.reconciliationId === undefined && current.reconciliationId !== undefined
                ? { reconciliationId: current.reconciliationId }
                : {}),
        };
        return { ...state, topics: { ...state.topics, [key]: merged } };
    }
    const currentConfirmed = isConfirmedBinding(current);
    let incomingWins;
    if (provisional) {
        incomingWins = !currentConfirmed && compareTopicOrigin(incoming, current) < 0;
    }
    else if (!currentConfirmed) {
        incomingWins = true;
    }
    else if (incoming.originNodeId !== undefined &&
        incoming.reconciliationId !== undefined &&
        current.reconciliationId === incoming.reconciliationId) {
        incomingWins = compareTopicOrigin(incoming, current) < 0;
    }
    else {
        incomingWins = false;
    }
    if (incomingWins) {
        const authoritative = {
            ...incoming,
            committed: !provisional,
            supersededByThreadId: undefined,
        };
        const next = {
            ...state,
            topics: {
                ...state.topics,
                [key]: authoritative,
            },
            supersededTopics: supersededDuplicate(state, current, authoritative),
        };
        return reconcileSupersededState(next);
    }
    const next = {
        ...state,
        supersededTopics: supersededDuplicate(state, incoming, current),
    };
    return reconcileSupersededState(next);
}
/** Apply one committed command without side effects or wall-clock reads. */
export function applyHubCommand(previous, command, options = {}) {
    const provisional = options.provisional === true;
    let state = previous.supersededTopics === undefined ? { ...previous, supersededTopics: [] } : previous;
    switch (command.type) {
        case 'tg.receive': {
            const firstId = command.updates[0]?.update_id;
            const cursorReset = firstId !== undefined &&
                state.pendingUpdates.length === 0 &&
                state.telegramFetchOffset !== undefined &&
                firstId < state.telegramFetchOffset - 1;
            const known = new Set([
                ...(cursorReset ? [] : state.consumedUpdateIds),
                ...state.pendingUpdates.map((update) => update.update_id),
            ]);
            const additions = command.updates.filter((update) => !known.has(update.update_id));
            return {
                ...state,
                consumedUpdateIds: cursorReset ? [] : state.consumedUpdateIds,
                telegramFetchOffset: cursorReset
                    ? command.nextOffset
                    : Math.max(state.telegramFetchOffset ?? 0, command.nextOffset),
                pendingUpdates: [...state.pendingUpdates, ...additions],
            };
        }
        case 'tg.consume': {
            const ids = new Set(command.updateIds);
            return {
                ...state,
                pendingUpdates: state.pendingUpdates.filter((update) => !ids.has(update.update_id)),
                consumedUpdateIds: uniqueRecent(state.consumedUpdateIds, command.updateIds),
            };
        }
        case 'events.ingest': {
            const known = new Set([
                ...state.seenEventIds,
                ...state.pendingEvents.map((event) => event.id),
            ]);
            const additions = command.events.filter((event) => !known.has(event.id));
            return {
                ...state,
                pendingEvents: [...state.pendingEvents, ...additions],
                seenEventIds: uniqueRecent(state.seenEventIds, additions.map((event) => event.id)),
            };
        }
        case 'events.consume': {
            const ids = new Set(command.ids);
            return { ...state, pendingEvents: state.pendingEvents.filter((event) => !ids.has(event.id)) };
        }
        case 'hub.bind':
            return { ...state, boundChatId: command.chatId, boundOwnerId: command.ownerId };
        case 'hub.unbind':
            return { ...state, boundChatId: undefined, boundOwnerId: undefined };
        case 'topic.bind':
            return bindTopic(state, command.topic, provisional);
        case 'topic.patch': {
            const key = topicKey(command.nodeId, command.sessionId);
            const current = state.topics[key];
            if (current === undefined)
                return state;
            const updated = {
                ...current,
                ...(command.title === undefined ? {} : { title: command.title }),
                ...(command.verbose === undefined ? {} : { verbose: command.verbose }),
                ...(command.pinnedMessageId === undefined
                    ? {}
                    : { pinnedMessageId: command.pinnedMessageId }),
            };
            return { ...state, topics: { ...state.topics, [key]: updated } };
        }
        case 'topic.abandon': {
            const key = topicKey(command.nodeId, command.sessionId);
            const current = state.topics[key];
            if (current === undefined || current.threadId !== undefined)
                return state;
            const topics = { ...state.topics };
            delete topics[key];
            return { ...state, topics };
        }
        case 'actions.register': {
            const merged = { ...state.actions, ...command.actions };
            const keys = Object.keys(merged).slice(-MAX_HISTORY);
            const actions = {};
            for (const key of keys) {
                const action = merged[key];
                if (action !== undefined)
                    actions[key] = action;
            }
            return { ...state, actions };
        }
        case 'outbox.enqueue': {
            const ids = new Set(state.outbox.map((item) => item.id));
            const completed = new Set(state.completedOutboxIds);
            const additions = [];
            for (const item of command.items) {
                if (ids.has(item.id) || completed.has(item.id) || state.boundChatId === undefined)
                    continue;
                ids.add(item.id);
                additions.push(normalizeEnqueuedItem(state, {
                    ...item,
                    chatId: state.boundChatId,
                    status: 'pending',
                    attempts: 0,
                }));
            }
            return { ...state, outbox: [...state.outbox, ...additions] };
        }
        case 'outbox.retarget': {
            const item = state.outbox.find((entry) => entry.id === command.id);
            if (item === undefined)
                return state;
            const convert = command.convertToSend === true || item.kind === 'edit';
            const updated = {
                ...item,
                threadId: command.threadId,
                ...(convert ? { kind: 'send', messageId: undefined } : {}),
                ...(item.status === 'sending'
                    ? {
                        status: 'pending',
                        claimedBy: undefined,
                        claimedTerm: undefined,
                        claimedEpoch: undefined,
                    }
                    : {}),
            };
            let interactions = state.interactions;
            if (item.interactionKey !== undefined) {
                const current = interactions[item.interactionKey];
                if (current !== undefined && (convert || current.threadId !== command.threadId)) {
                    interactions = {
                        ...interactions,
                        [item.interactionKey]: {
                            ...current,
                            threadId: command.threadId,
                            messageId: undefined,
                        },
                    };
                }
            }
            return {
                ...state,
                outbox: state.outbox.map((entry) => (entry.id === item.id ? updated : entry)),
                interactions,
            };
        }
        case 'outbox.discard': {
            const ids = new Set(command.ids);
            const removed = state.outbox.filter((item) => ids.has(item.id));
            if (removed.length === 0)
                return state;
            return {
                ...state,
                outbox: state.outbox.filter((item) => !ids.has(item.id)),
                completedOutboxIds: uniqueRecent(state.completedOutboxIds, removed.map((item) => item.id)),
            };
        }
        case 'outbox.claim': {
            const next = state.outbox.map((item) => item.id === command.id && item.status === 'pending'
                ? {
                    ...item,
                    status: 'sending',
                    claimedBy: command.nodeId,
                    claimedTerm: command.term,
                    claimedEpoch: command.epoch,
                    attempts: item.attempts + 1,
                }
                : item);
            return { ...state, outbox: next };
        }
        case 'outbox.settle': {
            const item = state.outbox.find((entry) => entry.id === command.id);
            if (item === undefined)
                return state;
            if (command.status === 'pending') {
                const next = state.outbox.map((entry) => entry.id === command.id
                    ? {
                        ...entry,
                        status: 'pending',
                        claimedBy: undefined,
                        claimedTerm: undefined,
                        claimedEpoch: undefined,
                        notBefore: command.notBefore,
                    }
                    : entry);
                return { ...state, outbox: next };
            }
            let interactions = state.interactions;
            if (command.status === 'sent' &&
                item.purpose === 'card' &&
                item.interactionKey !== undefined &&
                command.messageId !== undefined) {
                const current = interactions[item.interactionKey];
                if (current !== undefined) {
                    interactions = {
                        ...interactions,
                        [item.interactionKey]: {
                            ...current,
                            messageId: command.messageId,
                            threadId: item.threadId ?? current.threadId,
                        },
                    };
                }
            }
            let attention = state.attention;
            if (command.status !== 'sent') {
                const target = interactions[item.interactionKey ?? ''] ?? undefined;
                attention = [
                    ...attention,
                    {
                        id: `delivery:${item.id}`,
                        kind: 'unknown',
                        nodeId: target?.nodeId ?? 'hub',
                        ...(target === undefined ? {} : { sessionId: target.sessionId }),
                        text: `${command.status === 'unknown' ? 'Delivery outcome unknown' : 'Delivery failed'}: ${item.purpose}`,
                        createdAt: item.createdAt,
                    },
                ].slice(-MAX_ATTENTION);
            }
            return {
                ...state,
                interactions,
                attention,
                outbox: state.outbox.filter((entry) => entry.id !== command.id),
                completedOutboxIds: uniqueRecent(state.completedOutboxIds, [item.id]),
            };
        }
        case 'outbox.recover': {
            const stale = state.outbox.filter((item) => item.status === 'sending' &&
                (item.claimedBy !== command.nodeId ||
                    item.claimedTerm !== command.term ||
                    item.claimedEpoch !== command.epoch));
            if (stale.length === 0)
                return state;
            const staleIds = new Set(stale.map((item) => item.id));
            let attention = [...state.attention];
            for (const item of stale) {
                if (attention.some((entry) => entry.id === `delivery:${item.id}`))
                    continue;
                attention.push({
                    id: `delivery:${item.id}`,
                    kind: command.retryUnknown ? 'unknown' : 'unknown',
                    nodeId: item.claimedBy ?? 'hub',
                    text: command.retryUnknown
                        ? 'Delivery outcome unknown after leader change; retry scheduled'
                        : 'Delivery outcome unknown after leader change',
                    createdAt: item.createdAt,
                });
            }
            attention = attention.slice(-MAX_ATTENTION);
            if (command.retryUnknown) {
                return {
                    ...state,
                    attention,
                    outbox: state.outbox.map((item) => staleIds.has(item.id)
                        ? {
                            ...item,
                            status: 'pending',
                            claimedBy: undefined,
                            claimedTerm: undefined,
                            claimedEpoch: undefined,
                        }
                        : item),
                };
            }
            return {
                ...state,
                attention,
                outbox: state.outbox.filter((item) => !staleIds.has(item.id)),
                completedOutboxIds: uniqueRecent(state.completedOutboxIds, stale.map((item) => item.id)),
            };
        }
        case 'attention.add': {
            if (state.attention.some((item) => item.id === command.item.id))
                return state;
            return { ...state, attention: [...state.attention, command.item].slice(-MAX_ATTENTION) };
        }
        case 'attention.resolve':
            return { ...state, attention: resolveAttention(state, command.id) };
        case 'interaction.report': {
            const key = interactionKey(command.report.nodeId, command.report.callRef);
            if (state.interactions[key] !== undefined)
                return state;
            const interaction = {
                key,
                callRef: command.report.callRef,
                copyId: command.report.copyId,
                currentCopyId: command.report.copyId,
                copyIds: [command.report.copyId],
                nodeId: command.report.nodeId,
                sessionId: command.report.sessionId,
                ...(command.title === undefined ? {} : { title: command.title }),
                payload: command.report.payload,
                state: 'open',
                selections: {},
                ...(command.threadId === undefined ? {} : { threadId: command.threadId }),
                createdAt: command.report.createdAt,
                expiresAt: command.report.expiresAt,
            };
            const card = renderInteractionCard(interaction);
            state = {
                ...state,
                interactions: { ...state.interactions, [key]: interaction },
                attention: [...state.attention, attentionFor(command.report, key)].slice(-MAX_ATTENTION),
            };
            return {
                ...state,
                outbox: enqueue(state, {
                    id: `card:${interaction.callRef}`,
                    kind: 'send',
                    ...(command.threadId === undefined ? {} : { threadId: command.threadId }),
                    text: card.text,
                    replyMarkup: card.replyMarkup,
                    purpose: 'card',
                    interactionKey: key,
                    priority: 0,
                    createdAt: command.report.createdAt,
                }),
            };
        }
        case 'interaction.decide':
            return decide(state, interactionKey(command.nodeId, command.callRef), command.decision, command.outcomeText);
        case 'interaction.close': {
            const key = interactionKey(command.nodeId, command.callRef);
            const current = state.interactions[key];
            if (current === undefined || current.state !== 'open')
                return state;
            const updated = {
                ...current,
                state: command.state,
                outcomeText: command.outcomeText,
            };
            state = {
                ...state,
                interactions: { ...state.interactions, [key]: updated },
                attention: resolveAttention(state, `interaction:${key}`),
            };
            return {
                ...state,
                outbox: enqueue(state, {
                    id: `outcome:${current.callRef}`,
                    kind: 'edit',
                    ...(current.threadId === undefined ? {} : { threadId: current.threadId }),
                    text: command.outcomeText,
                    purpose: 'card-outcome',
                    interactionKey: key,
                    priority: 0,
                    createdAt: current.createdAt,
                }),
            };
        }
        case 'interaction.selection': {
            const key = interactionKey(command.nodeId, command.callRef);
            const current = state.interactions[key];
            if (current === undefined ||
                current.state !== 'open' ||
                current.currentCopyId !== command.copyId ||
                current.payload.kind !== 'question') {
                return state;
            }
            const question = current.payload.questions[command.questionIndex];
            const option = question?.options[command.optionIndex];
            if (question === undefined || option === undefined)
                return state;
            if (current.payload.questions.length === 1 && !question.multiSelect) {
                const answer = directAnswer(question.id, option.label);
                return decide(state, key, { kind: 'question', answer }, `Answered: ${option.label}`);
            }
            const slot = String(command.questionIndex);
            const selected = current.selections[slot] ?? [];
            const next = question.multiSelect && selected.includes(option.label)
                ? selected.filter((label) => label !== option.label)
                : question.multiSelect
                    ? [...selected, option.label]
                    : [option.label];
            return {
                ...state,
                interactions: {
                    ...state.interactions,
                    [key]: { ...current, selections: { ...current.selections, [slot]: next } },
                },
            };
        }
        case 'interaction.done': {
            const key = interactionKey(command.nodeId, command.callRef);
            const current = state.interactions[key];
            if (current === undefined ||
                current.state !== 'open' ||
                current.currentCopyId !== command.copyId ||
                current.payload.kind !== 'question') {
                return state;
            }
            if (current.payload.questions.some((_question, index) => (current.selections[String(index)]?.length ?? 0) === 0)) {
                return state;
            }
            const answer = optionAnswer(current, current.payload.questions.map((question, index) => ({
                index,
                value: {
                    id: question.id,
                    selected: current.selections[String(index)] ?? [],
                },
            })));
            return decide(state, key, { kind: 'question', answer }, `Answered: ${describeAnswer(answer)}`);
        }
        case 'draft.set': {
            const drafts = { ...state.drafts };
            if (command.draft === undefined)
                delete drafts[command.key];
            else
                drafts[command.key] = command.draft;
            return { ...state, drafts };
        }
    }
}
/** Convenience reducer used by tests and the Hub state holder. */
export class HubStateMachine {
    current;
    source;
    constructor(initial = emptyHubState(), source) {
        this.current = initial;
        this.source = source;
    }
    get state() {
        return this.source?.() ?? this.current;
    }
    apply(_index, _term, command) {
        this.current = applyHubCommand(this.state, command);
    }
    reset(snapshot) {
        this.current = snapshot;
    }
    snapshot() {
        return this.state;
    }
}
/** Key used for the single owner `/new` draft. */
export const DRAFT_KEY = 'owner';
export function topicFor(state, nodeId, sessionId) {
    return state.topics[topicKey(nodeId, sessionId)];
}
export function requireTopic(state, nodeId, sessionId) {
    return state.topics[topicKey(nodeId, sessionId)];
}
