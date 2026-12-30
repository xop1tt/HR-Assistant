import { isDesktop } from './desktop'
import type { SettingsSection } from './router'
import type { User } from './types'

// Кому и когда доступны разделы и отдельные настройки. Общий ответ для меню настроек и для ссылок в «Помощи»:
// ссылка не ведёт туда, куда человек не попадёт, а вместо этого объясняет почему.
export type Need = 'owner' | 'server' | 'local' | 'desktop'

const SECTION_NEEDS: Partial<Record<SettingsSection, Need[]>> = {
  app: ['desktop'],
  updates: ['desktop'],
  users: ['server', 'owner'],
  security: ['server', 'owner'],
  ai: ['owner'],
  'ai-limits': ['owner'],
  sources: ['owner'],
  data: ['owner'],
  transfer: ['local', 'owner'],
}

/** Чего не хватает, чтобы открыть раздел (и настройку в нём со своими условиями). undefined — доступно. */
export function missing(user: User, section: SettingsSection, needs: Need[] = []): Need | undefined {
  const have: Record<Need, boolean> = {
    owner: user.role === 'admin', local: Boolean(user.local_mode), server: !user.local_mode, desktop: isDesktop(),
  }
  return [...(SECTION_NEEDS[section] ?? []), ...needs].find((n) => !have[n])
}
