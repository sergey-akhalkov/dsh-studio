import { releaseNotesPath } from './release-notes.js';
import { parseStatus, releaseOutputProblems } from './release-tree.js';
import { readIdentity } from './state.js';
/** The exact commit message of an automated release, with its required and optional trailers. */
export function releaseCommitMessage(input) {
    if (input.occurrence !== undefined) {
        const parsed = /^\d{4}-\d{2}-\d{2}$/u.test(input.occurrence)
            ? new Date(`${input.occurrence}T00:00:00Z`)
            : undefined;
        if (parsed === undefined ||
            Number.isNaN(parsed.getTime()) ||
            parsed.toISOString().slice(0, 10) !== input.occurrence) {
            throw new Error(`backlog release: occurrence "${input.occurrence}" is not a YYYY-MM-DD date`);
        }
    }
    const excluded = [...new Set(input.excludedIssues ?? [])].sort((left, right) => left - right);
    for (const issue of excluded) {
        if (!Number.isSafeInteger(issue) || issue <= 0) {
            throw new Error(`backlog release: excluded issue ${String(issue)} is not a positive issue number`);
        }
    }
    const occurrence = input.occurrence === undefined ? '' : `Backlog-Occurrence: ${input.occurrence}\n`;
    const excludedLine = excluded.length === 0 ? '' : `Release-Excluded-Issues: ${excluded.join(', ')}\n`;
    return `release: ${input.version}\n\nBacklog-Release: ${input.version}\nRelease-Base: ${input.baselineTag}\nRelease-Head: ${input.head}\n${occurrence}${excludedLine}`;
}
/** Parse the machine-readable dry-run plan of `scripts/close-issues.ts`. */
export function parseCloseoutPreview(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return { ok: false, reason: 'the issue-close dry run returned unreadable JSON' };
    }
    if (!Array.isArray(parsed)) {
        return { ok: false, reason: 'the issue-close dry run returned no issue list' };
    }
    const issues = new Set();
    for (const entry of parsed) {
        const issue = typeof entry === 'object' && entry !== null && !Array.isArray(entry)
            ? entry.issue
            : undefined;
        if (typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue <= 0) {
            return { ok: false, reason: 'the issue-close dry run carries an unreadable issue entry' };
        }
        issues.add(issue);
    }
    return { ok: true, issues: [...issues].sort((left, right) => left - right) };
}
/** Compare the dry-run preview with the canonical issue set of the plan. */
export function compareCloseoutPreview(text, expectedIssues) {
    const preview = parseCloseoutPreview(text);
    if (!preview.ok)
        return { ok: false, issues: [], reason: preview.reason };
    const expected = [...new Set(expectedIssues)].sort((left, right) => left - right);
    const same = preview.issues.length === expected.length &&
        preview.issues.every((issue, index) => issue === expected[index]);
    if (!same) {
        return {
            ok: false,
            issues: preview.issues,
            reason: `the issue-close dry run plans [${preview.issues.join(', ')}] while the release plan expects [${expected.join(', ')}]`,
        };
    }
    return { ok: true, issues: preview.issues };
}
function firstLine(text) {
    return text.trim().split('\n')[0]?.trim() ?? '';
}
/**
 * Stage exactly the approved release outputs, verify the staged and remaining
 * tree, create the one release commit on the planned parent, and bind its
 * commit and tree SHAs. A failure at any pre-commit step creates no commit; a
 * post-commit verification failure reports the created commit state so the
 * caller can roll it back only under confirmed lock ownership.
 */
export async function stageAndCommitRelease(input) {
    const options = {
        cwd: input.root,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    };
    const identity = input.appIdentity ?? (await readIdentity(input.root).catch(() => undefined));
    if (identity === undefined ||
        identity.appLogin.trim() === '' ||
        identity.appAccountId === undefined ||
        String(identity.appAccountId).trim() === '') {
        return {
            ok: false,
            reason: 'the GitHub App identity is not recorded; the release commit was not created',
        };
    }
    const authorName = identity.appLogin.trim();
    const authorEmail = `${String(identity.appAccountId).trim()}+${authorName}@users.noreply.github.com`;
    const head = await input.git.run('git', ['rev-parse', 'HEAD'], options);
    if (head.exitCode !== 0) {
        return { ok: false, reason: `the checkout head could not be read: ${firstLine(head.stderr)}` };
    }
    if (head.stdout.trim() !== input.head) {
        return {
            ok: false,
            reason: `the checkout is at ${head.stdout.trim()}, not the planned release head ${input.head}; nothing was committed`,
        };
    }
    const status = await input.git.run('git', ['status', '--porcelain', '-z'], options);
    if (status.exitCode !== 0) {
        return {
            ok: false,
            reason: `the prepared tree could not be inspected: ${firstLine(status.stderr)}`,
        };
    }
    const entries = parseStatus(status.stdout);
    if (entries.length === 0) {
        return {
            ok: false,
            reason: 'the prepared tree carries no release changes; nothing was committed',
        };
    }
    const alreadyStaged = entries.filter((entry) => entry.status[0] !== ' ' && entry.status[0] !== '?');
    if (alreadyStaged.length > 0) {
        return {
            ok: false,
            reason: `the checkout index already carries staged changes before release staging: ${alreadyStaged
                .map((entry) => `${entry.status.trim()} ${entry.path}`)
                .join('; ')}; nothing was committed`,
        };
    }
    const problems = releaseOutputProblems(entries, input.version, input.root);
    if (problems.length > 0) {
        return {
            ok: false,
            reason: `the prepared tree carries unexpected changes: ${problems.join('; ')}`,
        };
    }
    for (const required of [releaseNotesPath(input.version), 'package.json']) {
        if (!entries.some((entry) => entry.path === required)) {
            return {
                ok: false,
                reason: `the prepared tree is missing the required release file ${required}; nothing was committed`,
            };
        }
    }
    const paths = [...new Set(entries.map((entry) => entry.path))].sort();
    const added = await input.git.run('git', ['add', '--', ...paths], options);
    if (added.exitCode !== 0) {
        return {
            ok: false,
            reason: `the approved release files could not be staged: ${firstLine(added.stderr)}`,
        };
    }
    const after = await input.git.run('git', ['status', '--porcelain', '-z'], options);
    if (after.exitCode !== 0) {
        return {
            ok: false,
            reason: `the staged tree could not be inspected: ${firstLine(after.stderr)}`,
        };
    }
    const staged = parseStatus(after.stdout);
    const unexpected = staged.filter((entry) => entry.status === '??' ||
        entry.status[1] !== ' ' ||
        !paths.includes(entry.path) ||
        !releaseOutputProblems([entry], input.version, input.root).every((problem) => !problem.includes('unexpected')));
    if (unexpected.length > 0) {
        return {
            ok: false,
            reason: `staging left unexpected or unstaged changes: ${unexpected
                .map((entry) => `${entry.status.trim()} ${entry.path}`)
                .join('; ')}`,
        };
    }
    const drift = await input.git.run('git', ['diff', '--exit-code'], options);
    if (drift.exitCode !== 0) {
        return {
            ok: false,
            reason: `the worktree still differs from the staged release tree: ${firstLine(drift.stdout || drift.stderr)}`,
        };
    }
    const check = await input.git.run('git', ['diff', '--cached', '--check'], options);
    if (check.exitCode !== 0) {
        return {
            ok: false,
            reason: `the staged release diff failed whitespace validation: ${firstLine(check.stdout || check.stderr)}`,
        };
    }
    const stagedTreeRead = await input.git.run('git', ['write-tree'], options);
    const stagedTree = stagedTreeRead.stdout.trim();
    if (stagedTreeRead.exitCode !== 0 || !/^[0-9a-f]{40}$/u.test(stagedTree)) {
        return {
            ok: false,
            reason: `the staged release tree could not be bound to a tree SHA: ${firstLine(stagedTreeRead.stderr)}`,
        };
    }
    if (input.expectedTree !== undefined && stagedTree !== input.expectedTree) {
        return {
            ok: false,
            reason: `the staged release tree ${stagedTree} differs from the validated tree ${input.expectedTree}; nothing was committed`,
        };
    }
    const validatedTree = input.expectedTree ?? stagedTree;
    const identityEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: authorName,
        GIT_AUTHOR_EMAIL: authorEmail,
        GIT_COMMITTER_NAME: authorName,
        GIT_COMMITTER_EMAIL: authorEmail,
    };
    const committed = await input.git.run('git', [
        'commit',
        '-m',
        releaseCommitMessage({
            version: input.version,
            baselineTag: input.baselineTag,
            head: input.head,
            ...(input.occurrence === undefined ? {} : { occurrence: input.occurrence }),
            ...(input.excludedIssues === undefined ? {} : { excludedIssues: input.excludedIssues }),
        }),
    ], { ...options, env: identityEnv });
    if (committed.exitCode !== 0) {
        return {
            ok: false,
            reason: `the release commit could not be created: ${firstLine(committed.stderr)}`,
        };
    }
    const postCommitFailure = (reason, commit) => ({
        ok: false,
        reason,
        postCommit: commit === undefined || commit === '' ? {} : { commit },
    });
    let commit = '';
    try {
        const created = await input.git.run('git', ['rev-parse', 'HEAD'], options);
        commit = created.stdout.trim();
        if (created.exitCode !== 0 || commit === '') {
            return postCommitFailure('the created release commit could not be read back');
        }
        const commitIdentity = await input.git.run('git', ['show', '-s', '--format=%an%x1f%ae%x1f%cn%x1f%ce', commit], options);
        const identityFields = commitIdentity.stdout.trim().split('\u001f');
        if (commitIdentity.exitCode !== 0 ||
            identityFields.length !== 4 ||
            identityFields[0] !== authorName ||
            identityFields[1] !== authorEmail ||
            identityFields[2] !== authorName ||
            identityFields[3] !== authorEmail) {
            return postCommitFailure(`the release commit identity could not be confirmed as the GitHub App ${authorName}`, commit);
        }
        const parents = await input.git.run('git', ['rev-list', '--parents', '-n', '1', commit], options);
        const ids = parents.stdout
            .trim()
            .split(/\s+/u)
            .filter((value) => value !== '');
        if (parents.exitCode !== 0 || ids.length !== 2 || ids[0] !== commit || ids[1] !== input.head) {
            return postCommitFailure(`the release commit ${commit} is not the sole child of the planned head ${input.head}`, commit);
        }
        const tree = await input.git.run('git', ['rev-parse', `${commit}^{tree}`], options);
        const treeSha = tree.stdout.trim();
        if (tree.exitCode !== 0 || treeSha === '') {
            return postCommitFailure('the release commit tree could not be read back', commit);
        }
        if (treeSha !== validatedTree) {
            return postCommitFailure(`the created release commit tree ${treeSha} differs from the validated tree ${validatedTree}`, commit);
        }
        return { ok: true, commit, tree: treeSha };
    }
    catch (error) {
        return postCommitFailure(`the created release commit could not be verified: ${error instanceof Error ? error.message : String(error)}`, commit);
    }
}
