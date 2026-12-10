import type { ReactNode } from 'react'
import { CoordinatorMark, type Translate } from './mark.tsx'
import { type CoordinatorLookup, createCoordinatorLookup } from './store.ts'

/**
 * Coordinator Client half: one quiet users icon in the Session row's existing
 * leading cell, identified by the row's Session ID through the Host's read
 * route. A Host without the slot or locale service stays inert.
 */

/** Client services the mark needs. */
export const inject = ['slots', 'locale']

/** The Client locale namespace. */
export const NS = 'dsh-studio-coordinator'

/** The registration id in the leading seat. */
export const REGISTRATION_ID = 'dsh-studio-coordinator'

/** The slot the mark occupies. */
export const SLOT = 'sidebar.session.row.leading'

/** Every visible string the bundle owns. */
export const EN: Readonly<Record<string, string>> = {
  'mark.label': 'Coordinator session',
}

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register(
    options: Record<string, unknown>,
    component: (props: { readonly sessionId?: string }) => ReactNode,
  ): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): Translate
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
}

/**
 * Register the leading-seat mark.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (slots === undefined || locale === undefined) return
  const t = locale.bind(NS)
  ctx.effect(() => locale.register(NS, 'en', EN))
  const lookup: CoordinatorLookup = createCoordinatorLookup()
  ctx.effect(() => () => lookup.dispose())
  ctx.effect(() =>
    slots.inject(SLOT, () =>
      slots.register(
        { name: SLOT, id: REGISTRATION_ID, order: 20, locale: NS },
        (props: { readonly sessionId?: string }) => (
          <CoordinatorMark sessionId={props.sessionId} lookup={lookup} t={t} />
        ),
      ),
    ),
  )
}
