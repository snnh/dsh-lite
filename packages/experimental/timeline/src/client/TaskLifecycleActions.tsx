import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { useCallback, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button,
  IconArchiveOffOutlineRegular,
  IconTrashOutlineRegular,
  Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Task, Tree } from '../records.ts'
import type { DeleteTaskRequest, RemoveTaskRequest } from './actions.ts'

/** Remove a task from the plan or delete it permanently after confirmation. */
export function TaskLifecycleActions({
  tree,
  task,
  removeTask,
  deleteTask,
  closed,
  t,
}: {
  tree: Tree
  task: Task
  removeTask: (request: RemoveTaskRequest) => Promise<void>
  deleteTask: (request: DeleteTaskRequest) => Promise<void>
  closed: () => void
} & PropsLocale<'timeline'>): ReactNode {
  const [confirming, setConfirming] = useState<'remove' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'removeTaskFailed' | 'deleteTaskFailed' | null>(null)
  const requestId = useRef('')
  const saving = useRef(false)
  const open = useCallback((mode: 'remove' | 'delete'): void => {
    requestId.current = randomUUID()
    setError(null)
    setConfirming(mode)
  }, [])
  const close = useCallback((): void => {
    if (saving.current) return
    setConfirming(null)
    setError(null)
  }, [])
  const submit = useCallback(async (): Promise<void> => {
    if (confirming === null || saving.current) return
    const mode = confirming
    saving.current = true
    setBusy(true)
    setError(null)
    let succeeded = false
    try {
      const request = { tree: tree.id, task: task.id, requestId: requestId.current }
      if (mode === 'remove') await removeTask(request)
      else await deleteTask(request)
      succeeded = true
    } catch {
      setError(mode === 'remove' ? 'removeTaskFailed' : 'deleteTaskFailed')
    } finally {
      saving.current = false
      setBusy(false)
    }
    if (succeeded) {
      setConfirming(null)
      closed()
    }
  }, [closed, confirming, deleteTask, removeTask, task.id, tree.id])
  const confirm = useCallback((): void => { void submit() }, [submit])
  const openRemove = useCallback((): void => { open('remove') }, [open])
  const openDelete = useCallback((): void => { open('delete') }, [open])
  const removing = confirming === 'remove'
  let description: string | undefined
  if (confirming === 'remove') description = t('removeTaskHint', { title: task.title })
  else if (confirming === 'delete') description = t('deleteTaskHint', { title: task.title })
  return (
    <>
      <div className="timeline-task-lifecycle" role="group" aria-label={t('taskControls')} aria-busy={busy}>
        <Button
          className="timeline-task-action"
          aria-label={t('removeTask')}
          title={t('removeTask')}
          disabled={busy || task.status === 'retired'}
          onClick={openRemove}
        >
          <IconArchiveOffOutlineRegular size={18} />
          <span>{t('removeTask')}</span>
        </Button>
        <Button
          className="timeline-task-action timeline-delete"
          aria-label={t('deleteTask')}
          title={t('deleteTask')}
          disabled={busy}
          onClick={openDelete}
        >
          <IconTrashOutlineRegular size={18} />
          <span>{t('deleteTask')}</span>
        </Button>
      </div>
      <Modal
        open={confirming !== null}
        onClose={close}
        title={t(removing ? 'removeTask' : 'deleteTask')}
        {...(confirming === 'delete' ? { tone: 'warning' as const } : {})}
        closeLabel={t('cancel')}
        className="timeline-task-confirm"
        {...(description === undefined ? {} : { description })}
        footer={
          <>
            <Button disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button
              variant={confirming === 'delete' ? 'outline' : 'primary'}
              className={confirming === 'delete' ? 'timeline-delete' : undefined}
              disabled={busy}
              onClick={confirm}
            >
              {t(removing ? 'removeTask' : 'deleteTask')}
            </Button>
          </>
        }
      >
        {error === null ? null : (
          <p className="timeline-error" role="alert">
            {t(error)}
          </p>
        )}
      </Modal>
    </>
  )
}
