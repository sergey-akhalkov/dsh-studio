/**
 * Session notifications Client half: registers the Settings → General preference
 * row, then starts the runtime that reads the session source and drives the OS
 * notification, the sound, and the title trace.
 */

import type { ReactNode } from 'react'
import { EN, NS, type Translate } from './i18n.ts'
import { createRuntime } from './runtime.ts'
import { NotificationsSettingsRow } from './settings.tsx'

/**
 * Client services the bundle declares; Cordis withholds activation until they
 * are present. `sessions` and `layout` decide whether the owner is already
 * looking at the affected conversation, and `uiSession.sessionStatus` is the
 * live status source the runtime reads directly. That service exists across the
 * supported DSH range; the `sessions.list` catalog fallback in the runtime stays
 * only as a defensive branch for a partial host.
 */
export const inject = ['slots', 'locale', 'sessions', 'layout', 'uiSession.sessionStatus']

/** The registration id of the settings row; it matches the generated row id. */
export const REGISTRATION_ID = 'dsh-studio-notifications'

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register<TProps>(
    options: Record<string, unknown>,
    component: (props: TProps) => ReactNode,
  ): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): Translate
}

interface ClientContext {
  get(name: string): unknown
  effect?(callback: () => () => void): () => void
}

/** Start the runtime and register the preference row. */
export function apply(ctx: ClientContext): void {
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (slots === undefined || locale === undefined) return
  const effect = (callback: () => () => void): void => {
    if (ctx.effect !== undefined) {
      ctx.effect(callback)
      return
    }
    callback()
  }
  effect(() => locale.register(NS, 'en', { ...EN }))
  const runtime = createRuntime(ctx, { translate: locale.bind(NS) })
  // Startup is its own effect, so delivery never waits for Settings to open.
  effect(() => runtime.start())

  effect(() =>
    slots.inject('settings.general.item', () =>
      slots.register<Parameters<typeof NotificationsSettingsRow>[0]>(
        {
          name: 'settings.general.item',
          id: REGISTRATION_ID,
          order: 60,
          locale: NS,
          inject: () => ({
            hooks: { preferences: runtime.preferences, permission: runtime.permission },
            setPreference: runtime.setPreference,
            requestPermission: runtime.requestPermission,
          }),
        },
        NotificationsSettingsRow,
      ),
    ),
  )
}
