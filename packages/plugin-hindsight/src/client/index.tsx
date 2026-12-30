/** Hindsight memory Client entry: status-first Settings section and dialogs. */
import type { ReactNode } from 'react'
import { CLIENT_ROUTES, createHindsightHostApi, type HindsightHostApi } from './api.js'
import { EN, type LocaleFace, NS, RU, registerLocale, type Translate } from './locale.js'
import { CSS, HindsightSettingsPage, HindsightSettingsView } from './settings.js'
import {
  createHindsightSettingsStore,
  type HindsightSettingsStore,
  type HindsightSettingsStoreOptions,
} from './store.js'

export const name = '@dsh-studio/plugin-hindsight'
export const inject = ['slots', 'locale']

export * from './settings-model.js'
export type {
  HindsightHostApi,
  HindsightSettingsStore,
  HindsightSettingsStoreOptions,
  LocaleFace,
  Translate,
}
export { CLIENT_ROUTES, CSS, EN, HindsightSettingsPage, HindsightSettingsView, NS, RU }

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register(
    options: {
      readonly name: string
      readonly id: string
      readonly order?: number
      readonly label?: () => string
      readonly locale?: string
    },
    component: (props: never) => unknown,
  ): () => void
}

interface ClientContext {
  get(name: string): unknown
  effect?(callback: () => unknown, label?: string): unknown
}

export interface HindsightClientOptions {
  readonly api?: HindsightHostApi
  readonly storeOptions?: HindsightSettingsStoreOptions
}

function HindsightMemoryIcon(props: { readonly size?: number }): ReactNode {
  const size = props.size ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.5 13.5 4v4.2c0 3-2.2 5.1-5.5 6.3-3.3-1.2-5.5-3.3-5.5-6.3V4L8 1.5Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M5.4 7.7 7.2 9.5l3.4-3.4"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Install the Hindsight Settings section independently of Remote Agents. */
export function activate(
  ctx: ClientContext,
  options: HindsightClientOptions = {},
): HindsightSettingsStore | undefined {
  const slots = ctx.get('slots') as SlotsFace | undefined
  if (
    slots === undefined ||
    typeof slots.inject !== 'function' ||
    typeof slots.register !== 'function'
  ) {
    return undefined
  }
  const locale = ctx.get('locale') as LocaleFace | undefined
  const t = registerLocale({ effect: (callback) => ctx.effect?.(callback) }, locale)
  const store = createHindsightSettingsStore(
    options.api ?? createHindsightHostApi(),
    options.storeOptions,
  )
  const effect = (callback: () => () => void, label: string): void => {
    if (typeof ctx.effect === 'function') ctx.effect(callback, label)
    else callback()
  }
  const Section = (): ReactNode => <HindsightSettingsPage store={store} t={t} />
  effect(
    () =>
      slots.inject('settings.section', () =>
        slots.register(
          {
            name: 'settings.section',
            id: 'hindsight-memory',
            order: 220,
            label: () => t('Hindsight memory'),
            locale: NS,
          },
          Section as (props: never) => unknown,
        ),
      ),
    'hindsight memory settings section',
  )
  effect(
    () =>
      slots.inject('settings.section.icon', () =>
        slots.register(
          {
            name: 'settings.section.icon',
            id: 'hindsight-memory',
            order: 220,
          },
          HindsightMemoryIcon as (props: never) => unknown,
        ),
      ),
    'hindsight memory settings icon',
  )
  effect(() => () => store.stop(), 'hindsight settings store')
  return store
}

/** Cordis client entry. The second config argument is intentionally ignored. */
export function apply(ctx: ClientContext): void {
  activate(ctx)
}
