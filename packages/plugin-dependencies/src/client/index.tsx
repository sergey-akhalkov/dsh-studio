/** Dependencies Client half: native Plugins-page settings registration. */
import type { ReactNode } from 'react'
import { DependenciesSettingsPage, type DependenciesSettingsProps, EN, RU } from './page.tsx'

export type { DependenciesSettingsProps, Translate } from './page.tsx'
export { DependenciesSettingsPage, EN, RU } from './page.tsx'

export const inject = ['slots', 'locale']

export const NS = 'dsh-studio-dependencies-settings'

/** Both the setup bundle and a standalone plugin bundle declare this row id. */
export const ROW_CONFIG_KEYS = [
  '@dsh-studio/setup#dsh-studio-dependencies',
  '@dsh-studio/plugin-dependencies#dsh-studio-dependencies',
] as const

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register(
    options: { readonly name: string; readonly key: string; readonly locale?: string },
    component: (props: DependenciesSettingsProps) => ReactNode,
  ): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
}

/** Register the page for the setup bundle row and the standalone plugin bundle row. */
export function apply(ctx: ClientContext): void {
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (slots === undefined || locale === undefined) return
  ctx.effect(() => locale.register(NS, 'en', EN as Record<string, string>))
  ctx.effect(() => locale.register(NS, 'ru', RU as Record<string, string>))
  ctx.effect(() =>
    slots.inject('plugins.row.config', () => {
      const disposers = ROW_CONFIG_KEYS.map((key) =>
        slots.register({ name: 'plugins.row.config', key, locale: NS }, (props) =>
          DependenciesSettingsPage(props),
        ),
      )
      return () => {
        for (const dispose of disposers) dispose()
      }
    }),
  )
}
