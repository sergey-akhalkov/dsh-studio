/** File-backed credential store used by acceptance processes instead of a live DSH home. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

interface CredentialDocument {
  version: 1
  refs: Record<string, string>
  records: Record<string, Record<string, unknown>>
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export class DshCredentialFileStore {
  private readonly filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }

  private readDocument(): CredentialDocument {
    if (!existsSync(this.filePath)) return { version: 1, refs: {}, records: {} }
    const parsed = parseYaml(readFileSync(this.filePath, 'utf8')) as unknown
    const body = asRecord(parsed)
    const refs: Record<string, string> = {}
    const rawRefs = asRecord(body.refs)
    for (const [key, value] of Object.entries(rawRefs)) {
      if (typeof value === 'string') refs[key] = value
    }
    const records: Record<string, Record<string, unknown>> = {}
    const rawRecords = asRecord(body.records)
    for (const [key, value] of Object.entries(rawRecords)) {
      records[key] = asRecord(value)
    }
    return { version: 1, refs, records }
  }

  private writeDocument(document: CredentialDocument): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.${randomUUID()}.tmp`
    writeFileSync(temporary, stringifyYaml(document), { encoding: 'utf8', mode: 0o600 })
    try {
      rmSync(this.filePath, { force: true })
      writeFileSync(this.filePath, readFileSync(temporary))
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  getRef(reference: string): string | undefined {
    return this.readDocument().refs[reference]
  }

  setRef(reference: string, value: string): void {
    const document = this.readDocument()
    document.refs[reference] = value
    this.writeDocument(document)
  }

  removeRef(reference: string): void {
    const document = this.readDocument()
    delete document.refs[reference]
    this.writeDocument(document)
  }

  get(reference: string): string | undefined {
    return this.getRef(reference)
  }

  async readRecord(key: string): Promise<Record<string, unknown> | undefined> {
    const value = this.readDocument().records[key]
    return value === undefined
      ? undefined
      : (JSON.parse(JSON.stringify(value)) as Record<string, unknown>)
  }

  async modifyRecord(
    key: string,
    mutate: (
      current: Record<string, unknown> | undefined,
    ) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown> | undefined> {
    const document = this.readDocument()
    const current = document.records[key]
    const next = await mutate(
      current === undefined
        ? undefined
        : (JSON.parse(JSON.stringify(current)) as Record<string, unknown>),
    )
    if (next === undefined) return current
    document.records[key] = JSON.parse(JSON.stringify(next)) as Record<string, unknown>
    this.writeDocument(document)
    return JSON.parse(JSON.stringify(next)) as Record<string, unknown>
  }

  removeRecord(key: string): void {
    const document = this.readDocument()
    delete document.records[key]
    this.writeDocument(document)
  }
}

/** DSH-shaped credential service over the file store, sufficient for the Hindsight/Remote Agents Hosts. */
export function credentialServiceFor(store: DshCredentialFileStore) {
  return {
    get: (reference: string): string | undefined => store.get(reference),
    describe: async (reference: string) => ({
      configured: store.getRef(reference) !== undefined,
      writable: true,
    }),
    set: async (reference: string, value: string): Promise<void> => {
      store.setRef(reference, value)
    },
    describeRecord: async (key: string) => ({
      configured: (await store.readRecord(key)) !== undefined,
      writable: true,
    }),
    readRecord: (key: string) => store.readRecord(key),
    modifyRecord: (
      key: string,
      mutate: (current: Record<string, unknown> | undefined) => unknown,
    ) => store.modifyRecord(key, mutate as never),
    deleteRecord: async (key: string): Promise<void> => {
      store.removeRecord(key)
    },
  }
}
