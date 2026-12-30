import { describe, expect, it, vi } from 'vitest'
import {
  buildHindsightDiagnostics,
  type HindsightDiagnosticEvent,
  HindsightDiagnostics,
  type HindsightDiagnosticsInput,
  webhookStatusFromSnapshot,
} from '../lib/index.js'

const NOW = Date.parse('2026-12-30T12:00:00Z')

function healthyInput(): HindsightDiagnosticsInput {
  return {
    writer: { nodeId: 'pc-1', generation: 4, ownershipMode: 'normal' },
    runtime: { version: '1.4.1', apiVersion: '1.4.1' },
    health: 'healthy',
    lastCompleteRemoteGeneration: {
      commit: 'abc123',
      generationId: 'snap-1',
      completedAt: NOW - 5 * 60_000,
    },
    mirror: { commit: 'abc123', inSync: true, lastSyncedAt: NOW - 60_000 },
    unpushed: { count: 0, queuedGenerationIds: [] },
    webhooks: {
      total: 2,
      ready: 2,
      disabled: 0,
      missingReferences: [],
      mismatchedReferences: [],
      reattached: ['wd_1', 'wd_2'],
      redactedCount: 2,
    },
    now: NOW,
  }
}

describe('Hindsight ownership and backup diagnostics', () => {
  it('reports healthy writer, runtime/API versions, generation age, mirror sync and sanitized webhook status', () => {
    const report = buildHindsightDiagnostics(healthyInput())
    expect(report).toMatchObject({
      writer: { nodeId: 'pc-1', generation: 4, ownershipMode: 'normal' },
      runtime: { version: '1.4.1', apiVersion: '1.4.1' },
      health: 'healthy',
      lastCompleteRemoteGeneration: {
        commit: 'abc123',
        generationId: 'snap-1',
        ageMs: 5 * 60_000,
      },
      mirror: { commit: 'abc123', inSync: true },
      unpushed: { count: 0, queuedGenerationIds: [] },
      remoteOutage: { durationMs: 0, active: false },
      escalation: { thresholdMs: 10_800_000, exceeded: false, externalOnly: true },
      events: [],
      notificationsSent: 0,
    })
    expect(report.webhooks).toMatchObject({ total: 2, ready: 2, disabled: 0, redactedCount: 2 })
  })

  it('reports a remote outage with unpushed work, last backup age and event-only escalation', () => {
    const events: HindsightDiagnosticEvent[] = []
    const logs: string[] = []
    const diagnostics = new HindsightDiagnostics({
      now: () => NOW,
      escalationThresholdMs: 60_000,
      emitEvent: (event) => events.push(event),
      log: (line) => logs.push(line),
    })
    const input: HindsightDiagnosticsInput = {
      ...healthyInput(),
      health: 'unavailable',
      lastCompleteRemoteGeneration: {
        commit: 'old-head',
        generationId: 'snap-old',
        completedAt: NOW - 3 * 60 * 60_000,
      },
      mirror: { commit: 'old-head', inSync: false, lastSyncedAt: NOW - 3 * 60 * 60_000 },
      unpushed: { count: 2, queuedGenerationIds: ['snap-local-1', 'snap-local-2'] },
      remoteOutage: { since: NOW - 120_000 },
      sensitiveValues: ['sentinel-diagnostic-secret'],
    }
    const first = diagnostics.update(input)
    expect(first.health).toBe('unavailable')
    expect(first.remoteOutage).toEqual({ durationMs: 120_000, active: true })
    expect(first.lastCompleteRemoteGeneration?.ageMs).toBe(3 * 60 * 60_000)
    expect(first.unpushed).toEqual({
      count: 2,
      queuedGenerationIds: ['snap-local-1', 'snap-local-2'],
    })
    expect(first.escalation).toEqual({
      thresholdMs: 60_000,
      exceeded: true,
      externalOnly: true,
    })
    expect(first.events).toHaveLength(1)
    expect(first.events[0]).toMatchObject({
      type: 'hindsight.outage.escalation',
      severity: 'warning',
      details: { durationMs: 120_000, thresholdMs: 60_000, writerNodeId: 'pc-1' },
    })
    expect(first.notificationsSent).toBe(0)
    expect(events).toHaveLength(1)
    expect(logs.join('\n')).not.toContain('sentinel-diagnostic-secret')
    expect(JSON.stringify(first)).not.toContain('sentinel-diagnostic-secret')

    // The escalation event is emitted once for the outage, not once per status poll.
    const second = diagnostics.update({ ...input, now: NOW + 1000 })
    expect(second.events).toEqual([])
    expect(events).toHaveLength(1)
    expect(second.remoteOutage.durationMs).toBe(121_000)
    expect(second.notificationsSent).toBe(0)
  })

  it('reports automatic conflict resolution outcome and merge failure without a manual queue or notifications', () => {
    const merged = buildHindsightDiagnostics({
      ...healthyInput(),
      mergeOutcome: {
        status: 'merged',
        winnerGenerationId: 'snap-winner',
        loserArchive: 'quarantine/loser-1/snapshot.zip',
      },
    })
    expect(merged.mergeOutcome).toMatchObject({
      status: 'merged',
      winnerGenerationId: 'snap-winner',
      loserArchive: 'quarantine/loser-1/snapshot.zip',
    })
    expect(merged.events).toEqual([
      expect.objectContaining({
        type: 'hindsight.conflict.merge',
        severity: 'info',
        details: expect.objectContaining({ status: 'merged' }),
      }),
    ])
    expect(merged.notificationsSent).toBe(0)

    const failed = buildHindsightDiagnostics({
      ...healthyInput(),
      mergeOutcome: {
        status: 'failed',
        winnerGenerationId: 'snap-winner',
        error: 'merge failed while reading sentinel-merge-secret',
      },
      sensitiveValues: ['sentinel-merge-secret'],
    })
    expect(failed.mergeOutcome.error).toBe('merge failed while reading [REDACTED]')
    expect(failed.events[0]).toMatchObject({
      type: 'hindsight.conflict.merge',
      severity: 'warning',
    })
    expect(JSON.stringify(failed)).not.toContain('sentinel-merge-secret')
    expect(failed.notificationsSent).toBe(0)
  })

  it('keeps escalation state external-only and emits no event below the threshold', () => {
    const below = buildHindsightDiagnostics({
      ...healthyInput(),
      remoteOutage: { durationMs: 30_000 },
      escalationThresholdMs: 60_000,
    })
    expect(below.escalation).toMatchObject({ exceeded: false, externalOnly: true })
    expect(below.events).toEqual([])
    expect(below.notificationsSent).toBe(0)

    const emitEvent = vi.fn()
    const above = new HindsightDiagnostics({
      now: () => NOW,
      escalationThresholdMs: 60_000,
      emitEvent,
    }).update({
      ...healthyInput(),
      remoteOutage: { durationMs: 61_000 },
    })
    expect(above.escalation.exceeded).toBe(true)
    expect(above.events.map((event) => event.type)).toEqual(['hindsight.outage.escalation'])
    expect(emitEvent).toHaveBeenCalledTimes(1)
    expect(above.notificationsSent).toBe(0)
  })

  it('summarizes missing, mismatched and matched webhook sidecars without echoing values', () => {
    const status = webhookStatusFromSnapshot({
      webhookDiagnostics: [
        { deliveryRef: 'wd_ready', status: 'ready' },
        { deliveryRef: 'wd_missing', status: 'missing-reference' },
        { deliveryRef: 'wd_mismatch', status: 'mismatched-reference' },
      ],
      webhookDeliveries: [{ url: 'synthetic-url', secret: 'sentinel-webhook-secret' }],
    })
    expect(status).toEqual({
      total: 3,
      ready: 1,
      disabled: 2,
      missingReferences: ['wd_missing'],
      mismatchedReferences: ['wd_mismatch'],
      reattached: ['wd_ready'],
      redactedCount: 1,
    })
    const report = buildHindsightDiagnostics({
      ...healthyInput(),
      webhooks: {
        ...status,
        // Even if a caller attaches untyped extra fields, only allowlisted status is copied.
        url: 'https://hooks.example.test/?token=sentinel-extra-url',
        secret: 'sentinel-extra-secret',
      } as never,
      sensitiveValues: ['sentinel-extra-secret', 'sentinel-extra-url'],
    })
    expect(report.webhooks).toMatchObject({
      total: 3,
      ready: 1,
      disabled: 2,
      missingReferences: ['wd_missing'],
      mismatchedReferences: ['wd_mismatch'],
      reattached: ['wd_ready'],
      redactedCount: 1,
    })
    const text = JSON.stringify(report)
    expect(text).not.toContain('sentinel-webhook-secret')
    expect(text).not.toContain('sentinel-extra-secret')
    expect(text).not.toContain('sentinel-extra-url')
    expect(text).not.toContain('https://hooks.example.test')
  })
})
