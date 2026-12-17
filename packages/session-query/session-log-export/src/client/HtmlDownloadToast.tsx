/** Root overlay toast reporting a failed standalone HTML download preflight. */
import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SessionHtmlDownloadState } from './html-controller.ts'
import { NS } from './locales.ts'

/** HTML download failure state and dismissal bound into the root overlay entry. */
export interface SessionHtmlDownloadToastInjected {
  hooks: { sessionHtmlDownload: ObservableSnapshot<SessionHtmlDownloadState> }
  dismiss: () => void
}

/** Props of the root overlay HTML download failure toast. */
export type SessionHtmlDownloadToastProps = PropsRuntime<'shell.overlay'>
  & PropsLocale<typeof NS>
  & InjectFace<SessionHtmlDownloadToastInjected>

/**
 * Show the failed HTML download outcome outside the Session Header and menu lifetime.
 * @param props - HTML download notice hook, dismissal action, and localized copy.
 * @returns the failure toast, or null while no notice shows.
 */
export function SessionHtmlDownloadToast({
  useSessionHtmlDownload, dismiss, t,
}: SessionHtmlDownloadToastProps): ReactNode {
  const notice = useSessionHtmlDownload(state => state.notice)
  if (notice === null) return null
  return (
    <Toast
      key={notice.seq}
      text={t('toast.htmlDownloadFailed')}
      icon={<IconWarningOutlineRegular />}
      onDone={dismiss}
    />
  )
}
