/**
 * Browser runtime governor plugin: registers the locale dictionaries, the
 * right-sidebar tab type and body, and the plugin-owned Host snapshot monitor.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { de, en, es, fr, ja, pt, ru, zh, NS } from './locales.ts'
import { createRuntimeMonitor } from './monitor.ts'
import type { GovernorConfig } from './protocol.ts'
import { RuntimeGovernorPanel, type RuntimeGovernorInjected } from './RuntimeGovernorPanel.tsx'

/** Tab type identity and kind registered in the right Sidebar. */
const TAB_ID = '@deepseek-ai/dsh-client-ui-runtime-governor'
const TAB_KIND = 'runtime-governor'
/** Host plugin entry id whose configuration this panel edits. */
const GOVERNOR_CONFIG_ID = 'runtime-governor'

/** Required browser services. */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'connection', 'configForms']

/**
 * Client plugin body: register dictionaries, the right-sidebar tab type and
 * body, configuration writes, and the snapshot monitor.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, de, es, fr, pt, ru }), 'ui-runtime-governor: dictionaries')
  const connection = ctx.get('connection') as ConnectionHandle
  const settings = ctx.configForms.get<GovernorConfig>(GOVERNOR_CONFIG_ID)
  const monitor = createRuntimeMonitor(connection)
  ctx.effect(() => () => { monitor.dispose() }, 'ui-runtime-governor: monitor')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    priority: 'builtin',
    title: () => t('title'),
    guide: [{
      id: TAB_KIND,
      order: 40,
      title: () => t('title'),
      description: () => t('guide'),
      icon: IconGaugeOutlineRegular,
    }],
  }), 'ui-runtime-governor: tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TAB_ID,
    locale: NS,
    inject: (): RuntimeGovernorInjected => ({
      hooks: {
        monitor: monitor.state,
        settings,
        connection: connection.state,
        locale: ctx.locale,
      },
      attach: () => monitor.attach(),
      setLive: (live) => { monitor.setLive(live) },
      refresh: () => { monitor.refresh() },
      cancelJob: (id, owner) => monitor.cancelJob(owner === undefined ? { id } : { id, owner }),
      applySetting: (change, revision) => {
        if (change.value === undefined) {
          return settings.mutate([{ op: 'unset', path: [change.field] }], revision)
        }
        return settings.mutate([{ op: 'set', path: [change.field], value: change.value }], revision)
      },
    }),
  }, RuntimeGovernorPanel))
}
