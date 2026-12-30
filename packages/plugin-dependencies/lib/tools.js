const JSON_OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
        { type: 'text', text: JSON.stringify(value, null, 2) },
    ],
};
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Extract the invoking session id from a tool execution context. */
export function sessionIdOf(exec) {
    if (!isRecord(exec))
        return undefined;
    const agent = isRecord(exec.agent) ? exec.agent : undefined;
    const session = agent !== undefined && isRecord(agent.session) ? agent.session : undefined;
    const id = session?.id;
    return typeof id === 'string' && id.trim() !== '' ? id : undefined;
}
/** Build the three Host tools over one Dependencies runtime. */
export function createDependenciesTools(runtime) {
    const admitTool = {
        name: 'dependencies_admit',
        description: 'Admit the scheduled Dependencies maintenance occurrence for this session and return maintenance instructions only when admission succeeds. Call this from the Dependencies bootstrap prompt; it takes no arguments.',
        parameters: {
            type: 'object',
            properties: {},
            additionalProperties: false,
        },
        output: JSON_OUTPUT,
        async execute(_args, exec) {
            const sessionId = sessionIdOf(exec);
            if (sessionId === undefined) {
                return {
                    admitted: false,
                    reason: 'session-unavailable',
                    message: 'The invoking session is unavailable.',
                };
            }
            return runtime.admit(sessionId);
        },
    };
    const finishTool = {
        name: 'dependencies_finish',
        description: 'Record the final outcome of the admitted Dependencies maintenance occurrence for this session, including summary, PR/issue links, and blocker details.',
        parameters: {
            type: 'object',
            properties: {
                outcome: {
                    type: 'string',
                    enum: ['completed', 'failed', 'blocked', 'skipped'],
                    description: 'Final outcome of the maintenance occurrence',
                },
                summary: {
                    type: 'string',
                    description: 'Short summary of the maintenance result',
                },
                links: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'PR and issue links created or updated by the run',
                },
                blocker: {
                    type: 'string',
                    description: 'Concrete blocker details when the run is blocked or failed',
                },
            },
            required: ['outcome'],
            additionalProperties: false,
        },
        output: JSON_OUTPUT,
        async execute(args, exec) {
            const sessionId = sessionIdOf(exec);
            if (sessionId === undefined) {
                return { recorded: false, reason: 'session-unavailable' };
            }
            const input = isRecord(args) ? args : {};
            return runtime.finish(sessionId, {
                outcome: input.outcome,
                summary: input.summary,
                links: input.links,
                blocker: input.blocker,
            });
        },
    };
    const incidentsTool = {
        name: 'dependencies_incidents',
        description: 'List Dependencies missed-occurrence escalations and confirmable local observations, return packaged escalation instructions, confirm an owner-reviewed local unknown occurrence, or record escalation publication outcome, URL, blocker, or dismissal. Never starts maintenance.',
        parameters: {
            type: 'object',
            properties: {
                action: {
                    type: 'string',
                    enum: ['list', 'instructions', 'confirm', 'record', 'dismiss'],
                    description: 'Incidents operation to perform',
                },
                incidentKey: {
                    type: 'string',
                    description: 'Incident key of the escalation record',
                },
                occurrenceKey: {
                    type: 'string',
                    description: 'Occurrence key of the local unknown observation to confirm',
                },
                outcome: {
                    type: 'string',
                    enum: ['published', 'blocked', 'dismissed'],
                    description: 'Escalation publication outcome for record',
                },
                url: {
                    type: 'string',
                    description: 'Published issue URL',
                },
                note: {
                    type: 'string',
                    description: 'Blocker details or dismissal note',
                },
            },
            required: ['action'],
            additionalProperties: false,
        },
        output: JSON_OUTPUT,
        async execute(args, _exec) {
            const input = isRecord(args) ? args : {};
            return runtime.incidents({
                action: input.action,
                incidentKey: input.incidentKey,
                occurrenceKey: input.occurrenceKey,
                outcome: input.outcome,
                url: input.url,
                note: input.note,
            });
        },
    };
    return [admitTool, finishTool, incidentsTool];
}
