import { DEFAULT_CAPABILITIES, hasMarker, isRateLimitStatus, markerFor, ProviderError, revisionOf, } from './provider-contract.js';
import { INTENT_LABELS } from './workflow-types.js';
const API_VERSION = '2022-11-28';
const PER_PAGE = 100;
function labelsOf(value) {
    return (value ?? [])
        .map((label) => (typeof label === 'string' ? label : label.name))
        .filter((label) => typeof label === 'string' && label !== '');
}
function safeError(code, message, definite, status) {
    return new ProviderError(code, `github: ${message}`, definite, status);
}
export class GitHubAdapter {
    kind = 'github';
    capabilities = { ...DEFAULT_CAPABILITIES };
    #transport;
    #getToken;
    #baseUrl;
    constructor(options) {
        this.#transport = options.transport;
        this.#getToken = options.getToken;
        this.#baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/$/u, '');
    }
    async #request(method, path, body, absolute = false) {
        const token = await this.#getToken();
        if (token.trim() === '')
            throw safeError('unauthorized', 'bot token is empty', true);
        const request = {
            method,
            url: absolute ? path : `${this.#baseUrl}${path}`,
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github+json',
                'X-GitHub-Api-Version': API_VERSION,
                'User-Agent': 'dsh-openspec-issues',
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body }),
        };
        let response;
        try {
            response = await this.#transport(request);
        }
        catch {
            throw safeError('network', 'request outcome is unknown', false);
        }
        if (response.status >= 200 && response.status < 300)
            return response;
        if (isRateLimitStatus(response.status, response.headers)) {
            const retry = Number(response.headers['retry-after']);
            throw new ProviderError('rate-limited', 'github: rate limit exceeded', true, response.status, Number.isFinite(retry) && retry > 0 ? retry * 1000 : undefined);
        }
        if (response.status === 401)
            throw safeError('unauthorized', 'authentication failed', true, response.status);
        if (response.status === 403)
            throw safeError('forbidden', 'operation is forbidden', true, response.status);
        if (response.status === 404)
            throw safeError('not-found', 'object was not found', true, response.status);
        if (response.status === 409)
            throw safeError('conflict', 'operation conflicts with remote state', true, response.status);
        if (response.status === 422)
            throw safeError('invalid-response', 'provider rejected the request', true, response.status);
        throw safeError('network', `provider returned status ${String(response.status)}`, false, response.status);
    }
    async getActor() {
        const response = await this.#request('GET', '/user');
        const login = response.body?.login;
        if (typeof login !== 'string' || login === '')
            throw safeError('invalid-response', 'actor login is missing', true);
        return login;
    }
    async isMaintainer(binding, actor) {
        try {
            const response = await this.#request('GET', `/repos/${binding.scope}/collaborators/${encodeURIComponent(actor)}/permission`);
            const permission = response.body?.permission;
            return (permission === 'admin' ||
                permission === 'maintain' ||
                permission === 'write' ||
                permission === 'triage');
        }
        catch (error) {
            if (error instanceof ProviderError && error.code === 'not-found')
                return false;
            throw error;
        }
    }
    async #pages(path, query = {}) {
        const entries = [];
        for (let page = 1; page <= 1000; page += 1) {
            const params = new URLSearchParams();
            for (const [key, value] of Object.entries({ ...query, per_page: PER_PAGE, page })) {
                if (value !== undefined)
                    params.set(key, String(value));
            }
            const response = await this.#request('GET', `${path}?${params.toString()}`);
            if (!Array.isArray(response.body))
                throw safeError('invalid-response', 'expected a list response', true);
            entries.push(...response.body);
            if (response.body.length < PER_PAGE)
                return entries;
        }
        throw safeError('invalid-response', 'pagination limit exceeded', true);
    }
    #issue(binding, raw) {
        const number = raw.number;
        const url = raw.html_url ?? `https://github.com/${binding.scope}/issues/${String(number)}`;
        return {
            number,
            url,
            title: raw.title ?? '',
            state: raw.state === 'closed' ? 'closed' : 'open',
            labels: labelsOf(raw.labels),
            author: raw.user?.login ?? '',
            updatedAt: raw.updated_at ?? '',
        };
    }
    #comment(raw, kind) {
        const id = String(raw.id);
        const body = raw.body ?? '';
        const updatedAt = raw.updated_at ?? raw.created_at ?? '';
        return {
            id,
            revision: revisionOf(id, body, updatedAt),
            author: raw.user?.login ?? '',
            body,
            createdAt: raw.created_at ?? raw.submitted_at ?? '',
            updatedAt,
            kind,
            ...(raw.path === undefined ? {} : { path: raw.path }),
            ...(typeof raw.line === 'number' ? { line: raw.line } : {}),
            ...(kind === 'review' && raw.state !== undefined ? { reviewState: raw.state } : {}),
        };
    }
    #pull(binding, raw) {
        const number = raw.number;
        const state = raw.merged === true || (raw.merged_at !== null && raw.merged_at !== undefined)
            ? 'merged'
            : raw.state === 'closed'
                ? 'closed'
                : 'open';
        return {
            number,
            url: raw.html_url ?? `https://github.com/${binding.scope}/pull/${String(number)}`,
            title: raw.title ?? '',
            state,
            headBranch: raw.head?.ref ?? '',
            baseBranch: raw.base?.ref ?? '',
            ...(raw.head?.sha === undefined ? {} : { headSha: raw.head.sha }),
            ...(raw.merge_commit_sha != null ? { mergeCommit: raw.merge_commit_sha } : {}),
            labels: labelsOf(raw.labels),
            body: raw.body ?? '',
            ...(raw.user?.login === undefined ? {} : { author: raw.user.login }),
        };
    }
    async listCandidateIssues(binding, since) {
        const intent = new Set(Object.values(INTENT_LABELS));
        const raw = await this.#pages(`/repos/${binding.scope}/issues`, {
            state: 'open',
            ...(since === undefined ? {} : { since }),
        });
        const issues = raw
            .filter((issue) => issue.pull_request === undefined)
            .map((issue) => this.#issue(binding, issue))
            .filter((issue) => issue.labels.some((label) => intent.has(label)));
        let cursor = since ?? '';
        for (const issue of issues) {
            if (issue.updatedAt > cursor)
                cursor = issue.updatedAt;
        }
        return { issues, ...(cursor === '' ? {} : { cursor }) };
    }
    async observeIssue(binding, number) {
        const response = await this.#request('GET', `/repos/${binding.scope}/issues/${String(number)}`);
        const raw = response.body;
        const comments = await this.#pages(`/repos/${binding.scope}/issues/${String(number)}/comments`);
        return {
            issue: this.#issue(binding, raw),
            comments: comments.map((comment) => this.#comment(comment, 'issue-comment')),
        };
    }
    async observePullRequest(binding, number) {
        const response = await this.#request('GET', `/repos/${binding.scope}/pulls/${String(number)}`);
        const pullRequest = this.#pull(binding, response.body);
        const general = await this.#pages(`/repos/${binding.scope}/issues/${String(number)}/comments`);
        const inline = await this.#pages(`/repos/${binding.scope}/pulls/${String(number)}/comments`);
        const reviews = await this.#pages(`/repos/${binding.scope}/pulls/${String(number)}/reviews`);
        return {
            pullRequest,
            comments: [
                ...general.map((comment) => this.#comment(comment, 'issue-comment')),
                ...inline.map((comment) => this.#comment(comment, 'review-comment')),
                ...reviews
                    .filter((review) => (review.body ?? '') !== '' ||
                    ['CHANGES_REQUESTED', 'APPROVED'].includes(review.state ?? ''))
                    .map((review) => this.#comment(review, 'review')),
            ],
        };
    }
    async findPullRequest(binding, headBranch, baseBranch, marker) {
        const owner = binding.scope.split('/')[0] ?? '';
        const query = new URLSearchParams({
            state: 'all',
            head: `${owner}:${headBranch}`,
            base: baseBranch,
            per_page: String(PER_PAGE),
        });
        const response = await this.#request('GET', `/repos/${binding.scope}/pulls?${query.toString()}`);
        if (!Array.isArray(response.body))
            throw safeError('invalid-response', 'expected a list response', true);
        const match = response.body.find((pull) => marker === undefined || (pull.body ?? '').includes(marker));
        return match === undefined ? undefined : this.#pull(binding, match);
    }
    async #issueComments(binding, number) {
        return await this.#pages(`/repos/${binding.scope}/issues/${String(number)}/comments`);
    }
    async upsertComment(binding, input) {
        const body = `${input.body.trimEnd()}\n\n${input.marker}`;
        if (input.existingId !== undefined) {
            try {
                const updated = await this.#request('PATCH', `/repos/${binding.scope}/issues/comments/${input.existingId}`, { body });
                const raw = updated.body;
                return {
                    id: String(raw.id ?? input.existingId),
                    ...(raw.html_url === undefined ? {} : { url: raw.html_url }),
                };
            }
            catch (error) {
                if (!(error instanceof ProviderError) || error.code !== 'not-found')
                    throw error;
            }
        }
        const existing = (await this.#issueComments(binding, input.number)).find((comment) => hasMarker(comment.body ?? '', input.marker));
        if (existing !== undefined) {
            const updated = await this.#request('PATCH', `/repos/${binding.scope}/issues/comments/${String(existing.id)}`, { body });
            const raw = updated.body;
            return {
                id: String(raw.id ?? existing.id),
                ...(raw.html_url === undefined ? {} : { url: raw.html_url }),
            };
        }
        const created = await this.#request('POST', `/repos/${binding.scope}/issues/${String(input.number)}/comments`, { body });
        const raw = created.body;
        if (typeof raw.id !== 'number')
            throw safeError('invalid-response', 'created comment id is missing', true);
        return { id: String(raw.id), ...(raw.html_url === undefined ? {} : { url: raw.html_url }) };
    }
    async ensurePullRequest(binding, input) {
        if (input.number !== undefined) {
            try {
                const response = await this.#request('GET', `/repos/${binding.scope}/pulls/${String(input.number)}`);
                return this.#pull(binding, response.body);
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
        const created = await this.#request('POST', `/repos/${binding.scope}/pulls`, {
            title: input.title,
            body,
            head: input.headBranch,
            base: input.baseBranch,
        });
        return this.#pull(binding, created.body);
    }
    async setLabel(binding, target, label, present) {
        const number = String(target.number);
        if (present) {
            await this.#request('POST', `/repos/${binding.scope}/issues/${number}/labels`, {
                labels: [label],
            });
        }
        else {
            try {
                await this.#request('DELETE', `/repos/${binding.scope}/issues/${number}/labels/${encodeURIComponent(label)}`);
            }
            catch (error) {
                if (!(error instanceof ProviderError) || error.code !== 'not-found')
                    throw error;
            }
        }
    }
}
export function githubMarker(id) {
    return markerFor(id);
}
