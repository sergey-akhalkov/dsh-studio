import { appLoginOf, appTokenEnv, mintInstallationToken, readPrivateKey, } from './github.js';
function failure(remedy) {
    return { ok: false, remedy };
}
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
function firstLine(text) {
    return text.split('\n')[0]?.trim() ?? '';
}
function jsonOf(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
/** Run every missing-prerequisite check; the first failure owns the one remedy line. */
export async function runPreflight(input) {
    const signal = input.signal;
    if (input.config.tracker !== 'github') {
        return failure(`Configure tracker "github" in .dsh/backlog.json; no adapter exists for "${input.config.tracker}"`);
    }
    const auth = await input.gh.run('gh', ['auth', 'status'], { signal });
    if (auth.exitCode !== 0) {
        return failure(`Run \`gh auth login\` as the repository owner; \`gh auth status\` failed: ${firstLine(auth.stderr)}`);
    }
    const owner = await input.gh.run('gh', ['api', 'user', '--json', 'login'], { signal });
    const ownerLogin = jsonOf(owner.stdout)?.login;
    if (owner.exitCode !== 0 || typeof ownerLogin !== 'string' || ownerLogin.trim() === '') {
        return failure('Run `gh auth login` as the repository owner; the owner login could not be read');
    }
    if (input.config.app.appId === '' || input.config.app.installationId === '') {
        return failure('Set app.appId and app.installationId in .dsh/backlog.json to the installed GitHub App values');
    }
    let privateKey;
    try {
        privateKey = await readPrivateKey(input.credentials, input.config.app.privateKeySecret);
    }
    catch (error) {
        return failure(messageOf(error));
    }
    let token;
    try {
        token = (await mintInstallationToken({
            appId: input.config.app.appId,
            installationId: input.config.app.installationId,
            privateKey,
            api: input.api,
            ...(input.now === undefined ? {} : { now: input.now }),
            ...(signal === undefined ? {} : { signal }),
        })).token;
    }
    catch (error) {
        return failure(messageOf(error));
    }
    let appLogin;
    try {
        appLogin = await appLoginOf({
            appId: input.config.app.appId,
            privateKey,
            api: input.api,
            ...(input.now === undefined ? {} : { now: input.now }),
            ...(signal === undefined ? {} : { signal }),
        });
    }
    catch (error) {
        return failure(messageOf(error));
    }
    let repository;
    if (input.config.repository !== undefined) {
        repository = input.config.repository;
    }
    else {
        const view = await input.gh.run('gh', ['repo', 'view', '--json', 'nameWithOwner'], {
            cwd: input.root,
            env: appTokenEnv(token),
            signal,
        });
        const name = jsonOf(view.stdout)?.nameWithOwner;
        if (view.exitCode !== 0 || typeof name !== 'string' || name.trim() === '') {
            return failure('Run `gh repo view --json nameWithOwner` in the automation checkout; the target repository could not be read');
        }
        repository = name;
    }
    const installations = await input.api.request({
        method: 'GET',
        path: '/installation/repositories',
        token,
        ...(signal === undefined ? {} : { signal }),
    });
    const installed = installations.status === 200 &&
        (installations.data.repositories ?? []).some((entry) => String(entry.full_name).toLowerCase() === repository.toLowerCase());
    if (!installed) {
        return failure(`Install the GitHub App on ${repository} with contents, issues, and pull-request write access, then retry`);
    }
    const openspec = await input.openspec.run('openspec', ['list', '--json'], {
        cwd: input.root,
        signal,
    });
    const openspecRoot = jsonOf(openspec.stdout)?.root;
    if (openspec.exitCode !== 0 || openspecRoot === undefined || openspecRoot === null) {
        return failure('Run `openspec init` in the automation checkout; no OpenSpec root was found');
    }
    const labels = await input.gh.run('gh', ['label', 'list', '--limit', '100', '--json', 'name'], {
        cwd: input.root,
        env: appTokenEnv(token),
        signal,
    });
    const labelNames = (jsonOf(labels.stdout) ?? [])
        .map((entry) => (typeof entry.name === 'string' ? entry.name : ''))
        .filter((name) => name !== '');
    if (labels.exitCode !== 0) {
        return failure('Run `gh label list` with the app installation token; the label inventory could not be read');
    }
    for (const label of [
        input.config.labels.approval,
        input.config.labels.automation,
        input.config.labels.exploratory,
        input.config.labels.refactoring,
    ]) {
        if (!labelNames.includes(label)) {
            return failure(`Create the missing label "${label}" with \`gh label create "${label}"\``);
        }
    }
    const retro = input.config.jobs.find((job) => job.id === 'retro');
    if (retro?.enabled === true && input.tools?.get('session_retro_evidence') === undefined) {
        return failure('Enable the dsh-studio-session-retro row in the profile and start a fresh session for the enabled retro job');
    }
    return { ok: true, repository, ownerLogin, appLogin };
}
