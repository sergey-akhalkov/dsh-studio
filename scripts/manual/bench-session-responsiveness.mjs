#!/usr/bin/env node
/**
 * Isolated session-responsiveness bench harness.
 *
 * Creates throwaway small-history and large-history workspaces under the OS
 * temp directory (never the live DSH home, dev host, or Desktop profile),
 * signs run fixtures with a throwaway key, and measures the Workflows history
 * verification path at both sizes. DSH-owned interaction/phase intervals are
 * reported as unavailable until a compatible DSH build supplies their marks.
 *
 * Run: node scripts/manual/bench-session-responsiveness.mjs [--out report.json]
 * Options: --self-check, --samples N, --small N, --large N,
 *          --dsh-measurements compatible-samples.json
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const repository = resolve(scriptDirectory, '..', '..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index === -1 ? fallback : args[index + 1]
}
const selfCheck = args.includes('--self-check')
const samples = Number(option('--samples', '15'))
const smallCount = Number(option('--small', '12'))
const largeCount = Number(option('--large', '1553'))
const outPath = option('--out', undefined)
const measurementsPath = option('--dsh-measurements', undefined)

const DSH_INTERVALS = [
  { key: 'open-click-to-frame', thresholdMs: 100 },
  { key: 'stop-click-to-frame', thresholdMs: 100 },
  { key: 'open-to-ready', thresholdMs: 1000 },
  { key: 'turn-start-to-first-step', thresholdMs: 5000 },
  { key: 'request-to-first-chunk', thresholdMs: null },
]

const libUrl = (relative) =>
  pathToFileURL(join(repository, 'packages/plugin-workflows/lib', relative)).href
const { HostAuth } = await import(libUrl('host-auth.js'))
const runs = await import(libUrl('runs.js'))
const packageJson = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8'))
const workflowPackage = JSON.parse(
  readFileSync(join(repository, 'packages/plugin-workflows/package.json'), 'utf8'),
)
const bundleFile = join(repository, 'packages/plugin-workflows/lib/index.js')
const bundleIdentity = {
  package: workflowPackage.name,
  version: workflowPackage.version,
  libSha256: existsSync(bundleFile)
    ? createHash('sha256').update(readFileSync(bundleFile)).digest('hex')
    : 'unbuilt',
}
const gitRevision = (() => {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : 'unknown'
})()

const dsh = (() => {
  const cli = process.env.DSH_CLI ?? 'dsh'
  const isolated = mkdtempSync(join(tmpdir(), 'workflows-bench-dsh-home-'))
  try {
    const result = spawnSync(cli, ['--version'], {
      cwd: repository,
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, DSH_HOME: isolated },
    })
    const raw = `${result.stdout ?? ''}`.trim().split(/\r?\n/)[0] ?? ''
    const version = raw.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/u)?.[0] ?? 'unknown'
    const compatible =
      /^0\.2\.\d+/u.test(version) || (version.startsWith('0.2.2-') && !version.includes('-rc.0'))
    return {
      version,
      compatible,
      source: result.status === 0 ? 'cli' : 'unavailable',
    }
  } catch {
    return { version: 'unavailable', compatible: false, source: 'unavailable' }
  } finally {
    rmSync(isolated, { recursive: true, force: true })
  }
})()

function percentiles(values) {
  const sorted = [...values].sort((left, right) => left - right)
  const at = (fraction) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))]
  const rounded = (value) => Math.round(value * 1_000) / 1_000
  return {
    count: sorted.length,
    median: rounded(at(0.5) ?? 0),
    p90: rounded(at(0.9) ?? 0),
    p95: rounded(at(0.95) ?? 0),
    max: rounded(sorted.at(-1) ?? 0),
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const unavailable = (reason) => ({ status: 'unavailable', reason })

function dshIntervalEntries(size, measurements, build, reasonFor) {
  const entries = {}
  for (const spec of DSH_INTERVALS) {
    const samples =
      measurements !== undefined && build.compatible === true && isRecord(measurements[size])
        ? measurements[size][spec.key]
        : undefined
    if (samples === undefined) {
      entries[spec.key] = unavailable(reasonFor(spec.key))
      continue
    }
    if (
      !Array.isArray(samples) ||
      samples.length === 0 ||
      samples.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    ) {
      throw new Error(`${size}/${spec.key} measurements must be a non-empty array of finite ms`)
    }
    entries[spec.key] = { unit: 'ms', ...percentiles(samples) }
  }
  return entries
}

function acceptanceFor(groups) {
  const checked = []
  const violations = []
  const unavailableIntervals = []
  const externalModelLatency = {}
  for (const size of ['small', 'large']) {
    for (const spec of DSH_INTERVALS) {
      const entry = groups[size]?.[spec.key]
      if (entry === undefined || entry.status === 'unavailable' || typeof entry.p95 !== 'number') {
        const reason = entry?.reason ?? 'the interval was not measured'
        unavailableIntervals.push({ size, interval: spec.key, reason })
        if (spec.thresholdMs === null) {
          externalModelLatency[size] = { status: 'unavailable', reason }
        }
        continue
      }
      const measured = {
        status: 'measured',
        unit: 'ms',
        count: entry.count,
        median: entry.median,
        p90: entry.p90,
        p95: entry.p95,
        max: entry.max,
      }
      if (spec.thresholdMs === null) {
        externalModelLatency[size] = measured
        continue
      }
      const row = {
        size,
        interval: spec.key,
        p95: entry.p95,
        thresholdMs: spec.thresholdMs,
        pass: entry.p95 <= spec.thresholdMs,
      }
      checked.push(row)
      if (!row.pass) violations.push(row)
    }
  }
  return {
    status:
      violations.length > 0 ? 'failed' : unavailableIntervals.length > 0 ? 'incomplete' : 'passed',
    thresholdsMs: Object.fromEntries(
      DSH_INTERVALS.filter((spec) => spec.thresholdMs !== null).map((spec) => [
        spec.key,
        spec.thresholdMs,
      ]),
    ),
    checked,
    violations,
    unavailable: unavailableIntervals,
    externalModelLatency,
  }
}

async function createWorkspace(label, count, auth) {
  const workspace = await mkdtemp(join(tmpdir(), `workflows-bench-${label}-`))
  const base = 1_700_000_000_000
  let nextIndex = 0
  const createNext = async () => {
    for (;;) {
      const index = nextIndex
      nextIndex += 1
      if (index >= count) return
      const id = `run-bench-${String(index).padStart(6, '0')}`
      let run = runs.createRun({
        definition: 'change-intake',
        trigger: 'tool.pre-execute',
        session: `bench-${String(index % 8)}`,
        workspace,
        context: { name: `change-${String(index % 97)}` },
        steps: ['requirements', 'approval'],
        now: base + index,
        id,
      })
      run = runs.settleStep(run, 'requirements', 'done', { at: base + index + 1 })
      run = runs.settleStep(run, 'approval', 'done', { at: base + index + 2 })
      run = runs.setRunStatus(run, 'completed', base + index + 3)
      await runs.writeRun(workspace, run, auth)
    }
  }
  const workers = Array.from({ length: Math.min(32, Math.max(1, count)) }, () => createNext())
  await Promise.all(workers)
  return workspace
}

const auth = HostAuth.fromKey(randomBytes(32))
const workspaces = []
try {
  const fixtures = {}
  for (const [label, count] of [
    ['small', smallCount],
    ['large', largeCount],
  ]) {
    const workspace = await createWorkspace(label, count, auth)
    workspaces.push(workspace)
    fixtures[label] = { workspace, runs: count }
  }
  const measured = {}
  for (const [label, fixture] of Object.entries(fixtures)) {
    const cold = []
    const warm = []
    const proofs = []
    let lastCount = 0
    let fullVerificationsWarm = 0
    for (let sample = 0; sample < samples; sample += 1) {
      await rm(runs.verifiedSnapshotPath(fixture.workspace), { force: true })
      let full = 0
      const coldStart = performance.now()
      const first = await runs.listAuthenticatedRunsReporting(fixture.workspace, auth, {
        onFullVerification: () => {
          full += 1
        },
      })
      cold.push(performance.now() - coldStart)
      if (!first.complete || full !== 1) throw new Error('cold verification did not complete')
      lastCount = first.runs.length
      let warmFull = 0
      const warmStart = performance.now()
      const second = await runs.listAuthenticatedRunsReporting(fixture.workspace, auth, {
        onFullVerification: () => {
          warmFull += 1
        },
      })
      warm.push(performance.now() - warmStart)
      fullVerificationsWarm += warmFull
      if (!second.complete || second.runs.length !== first.runs.length) {
        throw new Error('warm verification differed from the cold result')
      }
      const proofStart = performance.now()
      const proof = await runs.readRunStoreProof(fixture.workspace)
      proofs.push(performance.now() - proofStart)
      if (!proof.complete) throw new Error('store proof was incomplete')
    }
    measured[label] = {
      runs: lastCount,
      'history-verification-cold': { unit: 'ms', ...percentiles(cold), fullVerifications: 1 },
      'history-verification-warm': {
        unit: 'ms',
        ...percentiles(warm),
        fullVerifications: fullVerificationsWarm / samples,
      },
      'store-revision-proof': { unit: 'ms', ...percentiles(proofs) },
    }
  }
  let suppliedMeasurements
  let suppliedDsh
  if (measurementsPath !== undefined) {
    const parsed = JSON.parse(await readFile(resolve(process.cwd(), measurementsPath), 'utf8'))
    if (!isRecord(parsed)) throw new Error('the DSH measurements fixture must be a JSON object')
    if (parsed.dsh !== undefined) {
      if (
        !isRecord(parsed.dsh) ||
        typeof parsed.dsh.version !== 'string' ||
        typeof parsed.dsh.compatible !== 'boolean'
      ) {
        throw new Error('the DSH measurements fixture needs dsh.version and dsh.compatible')
      }
      suppliedDsh = {
        version: parsed.dsh.version,
        compatible: parsed.dsh.compatible,
        source: typeof parsed.dsh.source === 'string' ? parsed.dsh.source : 'measurements-fixture',
      }
    } else {
      suppliedDsh = {
        version: dsh.version,
        compatible: dsh.compatible,
        source: 'measurements-fixture',
      }
    }
    suppliedMeasurements = parsed
  }
  const reportedDsh = suppliedDsh ?? dsh
  const dshReason = (key) => {
    if (suppliedMeasurements !== undefined && suppliedDsh?.compatible !== true) {
      return `the supplied measurements are from an incompatible DSH build (${suppliedDsh?.version ?? 'unknown'}); DSH 0.3.0 is outside the supported range >=0.2.2-rc.2 <0.3.0`
    }
    if (suppliedMeasurements !== undefined) {
      return `the compatible DSH build did not supply ${key} samples to the bench`
    }
    if (dsh.compatible && dsh.source === 'cli') {
      return `the compatible DSH build did not supply ${key} samples to the bench; capture them and pass --dsh-measurements`
    }
    return `no compatible DSH 0.2.x CLI/host supplied measurements (installed: ${dsh.version}); DSH 0.3.0 is outside the supported range >=0.2.2-rc.2 <0.3.0`
  }
  const dshEntries = {
    small: dshIntervalEntries('small', suppliedMeasurements, reportedDsh, dshReason),
    large: dshIntervalEntries('large', suppliedMeasurements, reportedDsh, dshReason),
  }
  const intervals = {
    small: { ...measured.small, ...dshEntries.small },
    large: { ...measured.large, ...dshEntries.large },
  }
  const acceptance = acceptanceFor(intervals)
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    repositoryRevision: gitRevision,
    packageVersion: packageJson.version,
    workflowsBundle: bundleIdentity,
    dsh: reportedDsh,
    procedure:
      'pnpm build && node scripts/manual/bench-session-responsiveness.mjs --out docs/bench-session-responsiveness.json; each sample deletes the signed snapshot, times cold verification, then times a warm reuse and metadata revision proof in throwaway temp workspaces only. On a compatible DSH build, capture Open/Stop click-to-frame, Open-to-ready, turn/start-to-first-step/request-to-first-chunk samples separately at each history size and pass them with --dsh-measurements; p95 thresholds are checked independently per history size and any exceeding group fails acceptance.',
    workflowsExecutionSlo: {
      gate: 'pnpm exec vitest run packages/plugin-workflows/test/runtime/performance.test.ts packages/plugin-workflows/test/runtime/run-acceleration.test.ts packages/plugin-workflows/test/runtime/snapshot-performance.test.ts',
      metricsSource: 'packages/plugin-workflows/src/host/runtime/execution-metrics.ts',
      primaryMetrics: ['trigger-to-actionable-result', 'sdlc-blocked-time'],
      engineWarmOverheadP95Ms: 1500,
      engineWarmOverheadP99Ms: 4000,
      handlerOwnWorkMaxMs: 10,
      turnStoppingOwnWorkMaxMs: 15,
    },
    fixtures: {
      small: { runs: fixtures.small.runs },
      large: { runs: fixtures.large.runs },
    },
    intervals,
    acceptance,
  }
  if (selfCheck) {
    if (report.fixtures.large.runs !== largeCount || measured.large.runs !== largeCount) {
      throw new Error('large fixture count mismatch')
    }
    for (const label of ['small', 'large']) {
      for (const key of [
        'history-verification-cold',
        'history-verification-warm',
        'store-revision-proof',
      ]) {
        const entry = report.intervals[label][key]
        for (const field of ['count', 'median', 'p90', 'p95', 'max']) {
          if (typeof entry[field] !== 'number' || !Number.isFinite(entry[field])) {
            throw new Error(`${label}/${key}/${field} is not a finite number`)
          }
        }
      }
      if (report.intervals[label]['history-verification-warm'].fullVerifications !== 0) {
        throw new Error('warm verification unexpectedly verified the full history')
      }
    }
    for (const label of ['small', 'large']) {
      for (const spec of DSH_INTERVALS) {
        const entry = report.intervals[label][spec.key]
        if (entry.status === 'unavailable') {
          if (typeof entry.reason !== 'string' || entry.reason === '') {
            throw new Error(`${label}/${spec.key} lacks an unavailable reason`)
          }
          continue
        }
        for (const field of ['count', 'median', 'p90', 'p95', 'max']) {
          if (typeof entry[field] !== 'number' || !Number.isFinite(entry[field])) {
            throw new Error(`${label}/${spec.key}/${field} is not a finite number`)
          }
        }
      }
    }
    if (report.acceptance.status === 'failed' && report.acceptance.violations.length === 0) {
      throw new Error('a failed acceptance must name its threshold violation')
    }
    if (report.acceptance.status === 'passed') {
      if (report.acceptance.violations.length > 0 || report.acceptance.unavailable.length > 0) {
        throw new Error('a passed acceptance cannot carry violations or missing measurements')
      }
      for (const row of report.acceptance.checked) {
        if (row.p95 > row.thresholdMs) throw new Error('a passed acceptance exceeds a threshold')
      }
    }
    if (report.acceptance.status === 'incomplete' && report.acceptance.unavailable.length === 0) {
      throw new Error('an incomplete acceptance must name its missing measurements')
    }
    const measuredAt = (value) => ({
      unit: 'ms',
      count: 1,
      median: value,
      p90: value,
      p95: value,
      max: value,
    })
    const syntheticGroup = (clickFrame) => ({
      'open-click-to-frame': measuredAt(clickFrame),
      'stop-click-to-frame': measuredAt(50),
      'open-to-ready': measuredAt(500),
      'turn-start-to-first-step': measuredAt(1_000),
      'request-to-first-chunk': measuredAt(20_000),
    })
    const passing = acceptanceFor({
      small: syntheticGroup(40),
      large: syntheticGroup(80),
    })
    if (
      passing.status !== 'passed' ||
      passing.violations.length !== 0 ||
      passing.checked.length !== 8
    ) {
      throw new Error('synthetic passing groups were not accepted')
    }
    const failing = acceptanceFor({
      small: syntheticGroup(40),
      large: syntheticGroup(101),
    })
    if (
      failing.status !== 'failed' ||
      !failing.violations.some(
        (row) => row.size === 'large' && row.interval === 'open-click-to-frame',
      )
    ) {
      throw new Error('a group exceeding a p95 threshold was not rejected')
    }
    const incomplete = acceptanceFor({
      small: syntheticGroup(40),
      large: {
        ...syntheticGroup(80),
        'turn-start-to-first-step': unavailable('compatible host did not record it'),
      },
    })
    if (incomplete.status !== 'incomplete' || incomplete.unavailable.length === 0) {
      throw new Error('an unmeasured target interval was treated as accepted')
    }
  }
  const text = `${JSON.stringify(report, null, 2)}\n`
  if (outPath !== undefined) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(resolve(process.cwd(), outPath), text, 'utf8')
  } else {
    process.stdout.write(text)
  }
} finally {
  await Promise.all(workspaces.map((workspace) => rm(workspace, { recursive: true, force: true })))
}
