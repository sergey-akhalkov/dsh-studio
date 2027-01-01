import type { HttpRequest, HttpTransport } from '../../lib/provider-http.js'

export interface ScriptedComment {
  readonly author: string
  readonly body: string
}

export interface ScriptedPull {
  readonly state: 'open' | 'closed' | 'merged'
  readonly title: string
  readonly body: string
  readonly baseBranch: string
  readonly labels: readonly string[]
}

export interface ScriptedMergeFacts {
  readonly state: 'open' | 'closed' | 'merged'
  readonly mergeCommit?: string
  readonly baseBranch?: string
}

export interface ScriptedProvider {
  readonly requests: readonly HttpRequest[]
  readonly transport: HttpTransport
  addIssue(number: number, labels: readonly string[], body?: string): void
  addLabel(number: number, label: string): void
  setMergeFacts(number: number, facts: ScriptedMergeFacts): void
  issueLabels(number: number): readonly string[]
  issueComments(number: number): readonly ScriptedComment[]
  pull(number: number): ScriptedPull
}
