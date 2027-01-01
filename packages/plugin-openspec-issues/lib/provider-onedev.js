import { ProviderError, revisionOf, } from './provider-contract.js';
import { INTENT_LABELS } from './workflow-types.js';
function safeBackendError(error) {
    if (error instanceof ProviderError)
        return error;
    return new ProviderError('network', 'onedev: request outcome is unknown', false);
}
export class OneDevAdapter {
    kind = 'onedev';
    capabilities;
    #backend;
    constructor(backend) {
        this.#backend = backend;
        this.capabilities = {
            ...backend.capabilities,
            htmlArtifacts: backend.capabilities.htmlArtifacts === true &&
                typeof backend.attachArtifact === 'function' &&
                typeof backend.readArtifact === 'function',
            artifacts: backend.capabilities.artifacts === true && typeof backend.attachArtifact === 'function',
        };
    }
    async #call(run) {
        try {
            return await run();
        }
        catch (error) {
            throw safeBackendError(error);
        }
    }
    async getActor() {
        const actor = await this.#call(() => this.#backend.getActor());
        if (actor.id.trim() === '')
            throw new ProviderError('invalid-response', 'onedev: actor is missing', true);
        return actor.id;
    }
    async isMaintainer(binding, actor) {
        return await this.#call(() => this.#backend.isMaintainer(binding, actor));
    }
    #issue(raw) {
        return {
            number: raw.id,
            url: raw.url,
            title: raw.title,
            state: raw.state,
            labels: [...raw.labels],
            author: raw.author,
            updatedAt: raw.updatedAt,
        };
    }
    async listCandidateIssues(binding, since) {
        const intent = Object.values(INTENT_LABELS);
        const raw = await this.#call(() => this.#backend.listIssues(binding, {
            ...(since === undefined ? {} : { since }),
            labels: intent,
        }));
        const allowed = new Set(intent);
        const issues = raw.issues
            .filter((issue) => issue.state === 'open' && issue.labels.some((label) => allowed.has(label)))
            .map((issue) => this.#issue(issue));
        return { issues, ...(raw.cursor === undefined ? {} : { cursor: raw.cursor }) };
    }
    #comment(raw) {
        const updatedAt = raw.updatedAt ?? raw.createdAt;
        return {
            id: raw.id,
            revision: revisionOf(raw.id, raw.body, updatedAt),
            author: raw.author,
            body: raw.body,
            createdAt: raw.createdAt,
            ...(raw.updatedAt === undefined ? {} : { updatedAt: raw.updatedAt }),
            kind: raw.path === undefined ? 'issue-comment' : 'review-comment',
            ...(raw.resolved === undefined ? {} : { resolved: raw.resolved }),
            ...(raw.threadId === undefined ? {} : { threadId: raw.threadId }),
            ...(raw.replyToId === undefined ? {} : { replyToId: raw.replyToId }),
            ...(raw.path === undefined ? {} : { path: raw.path }),
            ...(raw.line === undefined ? {} : { line: raw.line }),
        };
    }
    async observeIssue(binding, number) {
        const issue = await this.#call(() => this.#backend.getIssue(binding, number));
        const comments = await this.#call(() => this.#backend.getIssueComments(binding, number));
        return {
            issue: this.#issue(issue),
            comments: comments.map((comment) => this.#comment(comment)),
        };
    }
    async observePullRequest(binding, number) {
        const pullRequest = await this.#call(() => this.#backend.getPullRequest(binding, number));
        const comments = await this.#call(() => this.#backend.getPullComments(binding, number));
        return {
            pullRequest,
            comments: [
                ...comments.general.map((comment) => this.#comment(comment)),
                ...comments.code.map((comment) => ({
                    ...this.#comment(comment),
                    kind: 'review-comment',
                })),
            ],
        };
    }
    async findPullRequest(binding, headBranch, baseBranch, marker) {
        return await this.#call(() => this.#backend.findPullRequest(binding, headBranch, baseBranch, marker));
    }
    async upsertComment(binding, input) {
        const body = `${input.body.trimEnd()}\n\n${input.marker}`;
        const target = { target: input.target, number: input.number };
        try {
            if (input.existingId !== undefined) {
                const updated = await this.#call(() => this.#backend.updateComment(binding, target, input.existingId, body));
                return { id: updated.id, ...(updated.url === undefined ? {} : { url: updated.url }) };
            }
            const existing = await this.#call(() => this.#backend.findComment(binding, target, input.marker));
            if (existing !== undefined) {
                const updated = await this.#call(() => this.#backend.updateComment(binding, target, existing.id, body));
                return { id: updated.id, ...(updated.url === undefined ? {} : { url: updated.url }) };
            }
            const created = await this.#call(() => this.#backend.createComment(binding, target, body));
            return { id: created.id, ...(created.url === undefined ? {} : { url: created.url }) };
        }
        catch (error) {
            throw safeBackendError(error);
        }
    }
    async ensurePullRequest(binding, input) {
        if (input.number !== undefined) {
            try {
                return await this.#call(() => this.#backend.getPullRequest(binding, input.number));
            }
            catch (error) {
                if (!(error instanceof ProviderError) || error.code !== 'not-found')
                    throw error;
            }
        }
        const found = await this.findPullRequest(binding, input.headBranch, input.baseBranch, input.marker);
        if (found !== undefined)
            return found;
        const body = `${input.body.trimEnd()}\n\n${input.marker}`;
        return await this.#call(() => this.#backend.createPullRequest(binding, { ...input, body }));
    }
    async setLabel(binding, target, label, present) {
        await this.#call(() => this.#backend.setLabel(binding, target, label, present));
    }
    async publishArtifact(binding, target, name, mediaType, bytes, marker) {
        if (!this.capabilities.artifacts ||
            this.#backend.attachArtifact === undefined ||
            this.#backend.readArtifact === undefined) {
            throw new ProviderError('unsupported', 'onedev: artifact publication is unavailable', true);
        }
        const ref = await this.#call(() => this.#backend.attachArtifact(binding, target, name, mediaType, bytes, marker));
        const readBack = await this.#call(() => this.#backend.readArtifact(binding, ref, marker));
        if (readBack === undefined ||
            readBack.name !== name ||
            readBack.mediaType !== mediaType ||
            readBack.bytes.length !== bytes.length) {
            throw new ProviderError('invalid-response', 'onedev: artifact read-back did not match', true);
        }
        return ref;
    }
}
