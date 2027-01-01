import { DEFAULT_CAPABILITIES, hasMarker, isRateLimitStatus, markerFor, ProviderError, revisionOf, withMarker, } from './provider-contract.js';
import { INTENT_LABELS } from './workflow-types.js';
const API_VERSION = '2022-11-28';
const PER_PAGE = 100;
const MAX_PAGES = 100;
const MAX_ETAG_ENTRIES = 128;
const DEFAULT_OVERLAP_MS = 5 * 60 * 1000;
const REVIEW_THREADS_QUERY = `query ReviewThreads($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          comments(first: 1) { nodes { databaseId } }
        }
      }
    }
  }
}`;
function labelsOf(value) {
    return (value ?? [])
        .map((label) => (typeof label === 'string' ? label : label.name))
        .filter((label) => typeof label === 'string' && label !== '');
}
function safeError(code, message, definite, status) {
    return new ProviderError(code, `github: ${message}`, definite, status);
}
function parseServerUrl(raw, allowPath) {
    const trimmed = raw.trim();
    if (trimmed === '')
        throw safeError('invalid-response', 'server URL is invalid', true);
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) && !/^https?:\/\//iu.test(trimmed)) {
        throw safeError('invalid-response', 'server URL is invalid', true);
    }
    let url;
    try {
        url = new URL(/^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`);
    }
    catch {
        throw safeError('invalid-response', 'server URL is invalid', true);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw safeError('invalid-response', 'server URL is invalid', true);
    }
    if (url.username !== '' || url.password !== '') {
        throw safeError('invalid-response', 'server URL must not contain credentials', true);
    }
    if (url.search !== '' || url.hash !== '') {
        throw safeError('invalid-response', 'server URL is invalid', true);
    }
    if (!allowPath && url.pathname !== '/' && url.pathname !== '') {
        throw safeError('invalid-response', 'server URL must not contain a path', true);
    }
    return url;
}
/** Maps a configured GitHub server (github.com or Enterprise host) to its REST API root. */
export function githubApiBaseUrl(server) {
    const url = parseServerUrl(server, false);
    const host = url.hostname.toLowerCase();
    if (host === 'github.com' || host === 'www.github.com' || host === 'api.github.com') {
        if (url.port !== '')
            throw safeError('invalid-response', 'server URL is invalid', true);
        return 'https://api.github.com';
    }
    return `${url.origin}/api/v3`;
}
function explicitBaseUrl(baseUrl) {
    const url = parseServerUrl(baseUrl, true);
    return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
}
function sameLogin(login, expected) {
    return login !== undefined && login.toLowerCase() === expected.toLowerCase();
}
function subtractOverlap(since, overlapMs) {
    if (overlapMs === 0)
        return since;
    const timestamp = Date.parse(since);
    if (!Number.isFinite(timestamp))
        return since;
    return new Date(timestamp - overlapMs).toISOString();
}
function matchesIssueUrl(binding, issueUrl, number) {
    if (issueUrl === undefined)
        return false;
    let pathname;
    try {
        pathname = new URL(issueUrl).pathname.replace(/\/+$/u, '');
    }
    catch {
        return false;
    }
    return pathname
        .toLowerCase()
        .endsWith(`/repos/${binding.scope}/issues/${String(number)}`.toLowerCase());
}
function normalizeLabelEvent(raw) {
    const action = raw.event === 'labeled' ? 'added' : raw.event === 'unlabeled' ? 'removed' : undefined;
    if (action === undefined)
        return undefined;
    const id = raw.id;
    const label = raw.label?.name;
    if ((typeof id !== 'number' && typeof id !== 'string') || id === '')
        return undefined;
    if (label === undefined || label === '')
        return undefined;
    return {
        id: String(id),
        action,
        label,
        actor: raw.actor?.login ?? '',
        createdAt: raw.created_at ?? '',
    };
}
function rootCommentId(raw, byId) {
    let current = raw;
    let parentId = raw.in_reply_to_id;
    const seen = new Set();
    while (parentId !== undefined && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = byId.get(parentId);
        if (parent === undefined)
            return parentId;
        current = parent;
        parentId = parent.in_reply_to_id;
    }
    return current.id;
}
export class GitHubAdapter {
    kind = 'github';
    capabilities = { ...DEFAULT_CAPABILITIES };
    #transport;
    #getToken;
    #baseUrl;
    #graphqlUrl;
    #assertOwnerCurrent;
    #now;
    #maxPages;
    #overlapMs;
    #etagCache = new Map();
    constructor(options) {
        this.#transport = options.transport;
        this.#getToken = options.getToken;
        this.#baseUrl =
            options.baseUrl === undefined
                ? githubApiBaseUrl(options.server ?? 'github.com')
                : explicitBaseUrl(options.baseUrl);
        if (options.server === undefined) {
            this.#graphqlUrl = `${this.#baseUrl}/graphql`;
        }
        else {
            const serverUrl = parseServerUrl(options.server, false);
            const host = serverUrl.hostname.toLowerCase();
            this.#graphqlUrl =
                host === 'github.com' || host === 'www.github.com' || host === 'api.github.com'
                    ? 'https://api.github.com/graphql'
                    : `${serverUrl.origin}/api/graphql`;
        }
        this.#assertOwnerCurrent = options.assertOwnerCurrent;
        this.#now = options.now ?? Date.now;
        this.#maxPages = Math.max(1, Math.floor(options.maxPages ?? MAX_PAGES));
        this.#overlapMs = Math.max(0, options.overlapMs ?? DEFAULT_OVERLAP_MS);
    }
    async #request(method, path, body) {
        let token;
        try {
            token = await this.#getToken();
        }
        catch {
            throw safeError('unauthorized', 'bot credential is unavailable', true);
        }
        if (typeof token !== 'string' || token.trim() === '') {
            throw safeError('unauthorized', 'bot token is empty', true);
        }
        const url = /^https?:\/\//u.test(path) ? path : `${this.#baseUrl}${path}`;
        const cached = method === 'GET' ? this.#etagCache.get(url) : undefined;
        const request = {
            method,
            url,
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github+json',
                'X-GitHub-Api-Version': API_VERSION,
                'User-Agent': 'dsh-openspec-issues',
                ...(cached === undefined ? {} : { 'If-None-Match': cached.etag }),
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body }),
        };
        this.#assertOwnerCurrent?.();
        let response;
        try {
            response = await this.#transport(request);
        }
        catch {
            throw safeError('network', 'request outcome is unknown', false);
        }
        if (response.status === 304 && method === 'GET') {
            const entry = cached ?? this.#etagCache.get(url);
            if (entry === undefined) {
                throw safeError('invalid-response', 'conditional response had no cached body', true, 304);
            }
            const headers = { ...entry.response.headers, ...response.headers };
            entry.response = { ...entry.response, headers };
            const etag = response.headers.etag;
            if (typeof etag === 'string' && etag !== '')
                entry.etag = etag;
            return {
                status: entry.response.status,
                headers: entry.response.headers,
                body: entry.response.body,
            };
        }
        if (response.status >= 200 && response.status < 300) {
            if (method === 'GET' && response.status === 200)
                this.#rememberEtag(url, response);
            return response;
        }
        if (isRateLimitStatus(response.status, response.headers)) {
            throw new ProviderError('rate-limited', 'github: rate limit exceeded', true, response.status, this.#retryAfterMs(response.headers));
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
    #rememberEtag(url, response) {
        const etag = response.headers.etag;
        if (typeof etag !== 'string' || etag === '')
            return;
        this.#etagCache.delete(url);
        this.#etagCache.set(url, { etag, response });
        while (this.#etagCache.size > MAX_ETAG_ENTRIES) {
            const oldest = this.#etagCache.keys().next().value;
            if (oldest === undefined)
                break;
            this.#etagCache.delete(oldest);
        }
    }
    #retryAfterMs(headers) {
        const retryAfter = headers['retry-after']?.trim();
        if (retryAfter !== undefined && retryAfter !== '') {
            const seconds = Number(retryAfter);
            if (Number.isFinite(seconds))
                return Math.max(0, Math.ceil(seconds * 1000));
            const timestamp = Date.parse(retryAfter);
            if (Number.isFinite(timestamp))
                return Math.max(0, timestamp - this.#now());
        }
        const reset = headers['x-ratelimit-reset']?.trim();
        if (reset !== undefined && reset !== '') {
            const epochSeconds = Number(reset);
            if (Number.isFinite(epochSeconds)) {
                return Math.max(0, epochSeconds * 1000 - this.#now());
            }
        }
        return undefined;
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
        for (let page = 1;; page += 1) {
            if (page > this.#maxPages) {
                throw safeError('invalid-response', 'pagination limit exceeded', false);
            }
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
    #comment(raw, kind, context = {}) {
        const id = String(raw.id);
        const body = raw.body ?? '';
        const updatedAt = raw.updated_at ?? raw.submitted_at ?? raw.created_at ?? '';
        const reviewState = kind === 'review' ? (raw.state ?? context.reviewState) : context.reviewState;
        const replyToId = raw.in_reply_to_id === undefined ? context.replyToId : String(raw.in_reply_to_id);
        const revisionContext = JSON.stringify([
            kind,
            reviewState ?? '',
            context.threadId ?? '',
            replyToId ?? '',
            context.resolved ?? null,
        ]);
        return {
            id,
            revision: revisionOf(id, body, updatedAt, revisionContext),
            author: raw.user?.login ?? '',
            body,
            createdAt: raw.created_at ?? raw.submitted_at ?? '',
            updatedAt,
            kind,
            ...(raw.path === undefined ? {} : { path: raw.path }),
            ...(typeof raw.line === 'number' ? { line: raw.line } : {}),
            ...(reviewState === undefined ? {} : { reviewState }),
            ...(context.threadId === undefined ? {} : { threadId: context.threadId }),
            ...(replyToId === undefined ? {} : { replyToId }),
            ...(context.resolved === undefined ? {} : { resolved: context.resolved }),
        };
    }
    #pull(binding, raw) {
        if (raw === null || raw === undefined || typeof raw.number !== 'number') {
            throw safeError('invalid-response', 'pull request is missing a number', true);
        }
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
        const querySince = since === undefined ? undefined : subtractOverlap(since, this.#overlapMs);
        const raw = await this.#pages(`/repos/${binding.scope}/issues`, {
            state: 'open',
            ...(querySince === undefined ? {} : { since: querySince }),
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
    async #labelEvents(binding, number) {
        const raw = await this.#pages(`/repos/${binding.scope}/issues/${String(number)}/events`);
        const events = [];
        for (const event of raw) {
            const normalized = normalizeLabelEvent(event);
            if (normalized !== undefined)
                events.push(normalized);
        }
        return events;
    }
    async observeIssue(binding, number) {
        const response = await this.#request('GET', `/repos/${binding.scope}/issues/${String(number)}`);
        const raw = response.body;
        const comments = await this.#pages(`/repos/${binding.scope}/issues/${String(number)}/comments`);
        const labelEvents = await this.#labelEvents(binding, number);
        return {
            issue: this.#issue(binding, raw),
            comments: comments.map((comment) => this.#comment(comment, 'issue-comment')),
            labelEvents,
        };
    }
    async #reviewThreads(binding, number) {
        const [owner, name] = binding.scope.split('/');
        if (owner === undefined || name === undefined || owner === '' || name === '') {
            throw safeError('invalid-response', 'binding scope is invalid', true);
        }
        const threads = new Map();
        let after = null;
        for (let page = 1; page <= this.#maxPages; page += 1) {
            const response = await this.#request('POST', this.#graphqlUrl, {
                query: REVIEW_THREADS_QUERY,
                variables: { owner, name, number, after },
            });
            const body = response.body;
            if (body === undefined || (body.errors !== undefined && body.errors !== null)) {
                throw safeError('invalid-response', 'review thread query failed', true);
            }
            const connection = body.data?.repository?.pullRequest?.reviewThreads;
            if (connection === undefined) {
                throw safeError('invalid-response', 'review threads are missing', true);
            }
            for (const node of connection.nodes ?? []) {
                const rootId = node.comments?.nodes?.[0]?.databaseId;
                if (typeof node.id === 'string' &&
                    typeof node.isResolved === 'boolean' &&
                    typeof rootId === 'number') {
                    threads.set(rootId, { id: node.id, resolved: node.isResolved });
                }
            }
            if (connection.pageInfo?.hasNextPage !== true)
                return threads;
            const cursor = connection.pageInfo.endCursor;
            if (typeof cursor !== 'string' || cursor === '') {
                throw safeError('invalid-response', 'review thread cursor is missing', true);
            }
            after = cursor;
        }
        throw safeError('invalid-response', 'pagination limit exceeded', false);
    }
    async observePullRequest(binding, number) {
        const response = await this.#request('GET', `/repos/${binding.scope}/pulls/${String(number)}`);
        const pullRequest = this.#pull(binding, response.body);
        const general = await this.#pages(`/repos/${binding.scope}/issues/${String(number)}/comments`);
        const inline = await this.#pages(`/repos/${binding.scope}/pulls/${String(number)}/comments`);
        const reviews = await this.#pages(`/repos/${binding.scope}/pulls/${String(number)}/reviews`);
        const labelEvents = await this.#labelEvents(binding, number);
        const threads = inline.length === 0
            ? new Map()
            : await this.#reviewThreads(binding, number);
        const reviewsById = new Map();
        for (const review of reviews)
            reviewsById.set(review.id, review);
        const inlineById = new Map();
        for (const comment of inline)
            inlineById.set(comment.id, comment);
        const inlineComments = inline.map((raw) => {
            const rootId = rootCommentId(raw, inlineById);
            const thread = threads.get(rootId);
            const review = raw.pull_request_review_id === undefined
                ? undefined
                : reviewsById.get(raw.pull_request_review_id);
            const replyToId = raw.in_reply_to_id === undefined ? undefined : String(raw.in_reply_to_id);
            return this.#comment(raw, 'review-comment', {
                ...(thread === undefined
                    ? { threadId: `review-thread:${String(rootId)}` }
                    : { threadId: thread.id, resolved: thread.resolved }),
                ...(replyToId === undefined ? {} : { replyToId }),
                ...(review?.state === undefined ? {} : { reviewState: review.state }),
            });
        });
        return {
            pullRequest,
            comments: [
                ...general.map((comment) => this.#comment(comment, 'issue-comment')),
                ...inlineComments,
                ...reviews
                    .filter((review) => (review.body ?? '') !== '' ||
                    ['CHANGES_REQUESTED', 'APPROVED'].includes(review.state ?? ''))
                    .map((review) => this.#comment(review, 'review')),
            ],
            labelEvents,
        };
    }
    #ownsPull(pull, bot, input) {
        return (sameLogin(pull.author, bot) &&
            pull.headBranch === input.headBranch &&
            pull.baseBranch === input.baseBranch &&
            hasMarker(pull.body, input.marker));
    }
    async #findPullRequest(binding, headBranch, baseBranch, marker, bot) {
        const owner = binding.scope.split('/')[0] ?? '';
        const raw = await this.#pages(`/repos/${binding.scope}/pulls`, {
            state: 'all',
            head: `${owner}:${headBranch}`,
            base: baseBranch,
        });
        const match = raw.find((pull) => sameLogin(pull.user?.login, bot) &&
            pull.head?.ref === headBranch &&
            pull.base?.ref === baseBranch &&
            (marker === undefined || hasMarker(pull.body ?? '', marker)));
        return match === undefined ? undefined : this.#pull(binding, match);
    }
    async findPullRequest(binding, headBranch, baseBranch, marker) {
        const bot = await this.getActor();
        return await this.#findPullRequest(binding, headBranch, baseBranch, marker, bot);
    }
    async #issueComments(binding, number) {
        return await this.#pages(`/repos/${binding.scope}/issues/${String(number)}/comments`);
    }
    async #readOwnedComment(binding, existingId, input, bot) {
        let response;
        try {
            response = await this.#request('GET', `/repos/${binding.scope}/issues/comments/${encodeURIComponent(existingId)}`);
        }
        catch (error) {
            if (error instanceof ProviderError && error.code === 'not-found')
                return undefined;
            throw error;
        }
        const raw = response.body;
        if (raw === undefined || typeof raw.id !== 'number') {
            throw safeError('invalid-response', 'comment is missing an id', true);
        }
        if (String(raw.id) !== existingId)
            return undefined;
        if (!sameLogin(raw.user?.login, bot))
            return undefined;
        if (!matchesIssueUrl(binding, raw.issue_url, input.number))
            return undefined;
        return raw;
    }
    async #updateComment(binding, id, body) {
        const updated = await this.#request('PATCH', `/repos/${binding.scope}/issues/comments/${String(id)}`, { body });
        const raw = updated.body;
        if (raw === undefined || typeof raw.id !== 'number') {
            throw safeError('invalid-response', 'updated comment is missing an id', true);
        }
        return {
            id: String(raw.id),
            ...(raw.html_url === undefined ? {} : { url: raw.html_url }),
        };
    }
    async upsertComment(binding, input) {
        const body = withMarker(input.body.trimEnd(), input.marker);
        const bot = await this.getActor();
        if (input.existingId !== undefined) {
            const existing = await this.#readOwnedComment(binding, input.existingId, input, bot);
            if (existing !== undefined) {
                try {
                    return await this.#updateComment(binding, existing.id, body);
                }
                catch (error) {
                    if (!(error instanceof ProviderError) || error.code !== 'not-found')
                        throw error;
                }
            }
        }
        const existing = (await this.#issueComments(binding, input.number)).find((comment) => sameLogin(comment.user?.login, bot) && hasMarker(comment.body ?? '', input.marker));
        if (existing !== undefined)
            return await this.#updateComment(binding, existing.id, body);
        const created = await this.#request('POST', `/repos/${binding.scope}/issues/${String(input.number)}/comments`, { body });
        const raw = created.body;
        if (raw === undefined || typeof raw.id !== 'number')
            throw safeError('invalid-response', 'created comment id is missing', true);
        return { id: String(raw.id), ...(raw.html_url === undefined ? {} : { url: raw.html_url }) };
    }
    async #updatePull(binding, existing, title, body) {
        try {
            const response = await this.#request('PATCH', `/repos/${binding.scope}/pulls/${String(existing.number)}`, { title, body });
            return this.#pull(binding, response.body);
        }
        catch (error) {
            if (!(error instanceof ProviderError) || error.definite)
                throw error;
            let current;
            try {
                const response = await this.#request('GET', `/repos/${binding.scope}/pulls/${String(existing.number)}`);
                current = this.#pull(binding, response.body);
            }
            catch {
                throw error;
            }
            if (current.title === title && current.body === body)
                return current;
            throw error;
        }
    }
    async ensurePullRequest(binding, input) {
        const desiredBody = withMarker(input.body, input.marker);
        const bot = await this.getActor();
        let existing;
        if (input.number !== undefined) {
            try {
                const response = await this.#request('GET', `/repos/${binding.scope}/pulls/${String(input.number)}`);
                const candidate = this.#pull(binding, response.body);
                if (this.#ownsPull(candidate, bot, input))
                    existing = candidate;
            }
            catch (error) {
                if (!(error instanceof ProviderError) || error.code !== 'not-found')
                    throw error;
            }
        }
        if (existing === undefined) {
            existing = await this.#findPullRequest(binding, input.headBranch, input.baseBranch, input.marker, bot);
        }
        if (existing === undefined) {
            const created = await this.#request('POST', `/repos/${binding.scope}/pulls`, {
                title: input.title,
                body: desiredBody,
                head: input.headBranch,
                base: input.baseBranch,
            });
            return this.#pull(binding, created.body);
        }
        if (existing.state !== 'open')
            return existing;
        if (existing.title === input.title && existing.body === desiredBody)
            return existing;
        return await this.#updatePull(binding, existing, input.title, desiredBody);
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
