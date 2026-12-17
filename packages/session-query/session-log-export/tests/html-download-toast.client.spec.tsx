// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionHtmlDownloadState } from '../src/client/html-controller.ts'
import { SessionHtmlDownloadToast } from '../src/client/HtmlDownloadToast.tsx'
import type { SessionHtmlDownloadToastProps } from '../src/client/HtmlDownloadToast.tsx'
import { en, zh } from '../src/client/locales.ts'

const unused = (): never => { throw new Error('This isolated component does not consume framework hooks') }
const standard: GlobalStandardProps = {
  useSessions: unused, useSessionStatus: unused, useSessionRetainInfo: unused,
  useSessionAccess: () => true, useRemoteAccess: () => true, useWorkspaceAccess: () => true,
  usePanelInfo: unused, useContextMenu: contextMenuHook(), ...responsiveHooks(), ...themeHooks(),
  useResource: unused, useWorkspaces: unused,
}

function bindSnapshot(store: ObservableSnapshot<SessionHtmlDownloadState>) {
  return function useSessionHtmlDownload<T>(selector: (state: SessionHtmlDownloadState) => T): T {
    return useSyncExternalStore(
      listener => store.subscribe(listener),
      () => selector(store.getSnapshot()),
    )
  }
}

function bench(notice: SessionHtmlDownloadState['notice'], dictionary: Record<string, string> = en) {
  const store = createSnapshotStore<SessionHtmlDownloadState>({ bySession: {}, notice })
  const dismiss = vi.fn()
  const props: SessionHtmlDownloadToastProps = {
    ...standard,
    useSessionHtmlDownload: bindSnapshot(store),
    dismiss,
    t: key => dictionary[key] ?? key,
  }
  return { ...render(<SessionHtmlDownloadToast {...props} />), store, dismiss, props }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Session HTML download toast', () => {
  it('shows the failure outcome and dismisses after the banner completes', () => {
    vi.useFakeTimers()
    const b = bench({ kind: 'failed', seq: 1 })
    expect(b.getByRole('alert').textContent).toBe('Could not download the Session as HTML. Try again.')
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(b.dismiss).toHaveBeenCalledOnce()
  })

  it('shows localized failure copy', () => {
    const b = bench({ kind: 'failed', seq: 2 })
    const dictionary: Record<string, string> = zh
    b.rerender(<SessionHtmlDownloadToast {...b.props} t={key => dictionary[key] ?? key} />)
    expect(b.getByRole('alert').textContent).toBe('无法将 Session 下载为 HTML，请重试')
  })

  it('renders nothing while no notice shows', () => {
    const b = bench(null)
    expect(b.container.childElementCount).toBe(0)
  })
})
