/**
 * Right Sidebar runtime governor panel: live Host diagnostics, browser
 * performance readings, active-job cancellation, and hot-applied governor
 * configuration.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { Button, IconGaugeOutlineRegular, SegmentedControl, Switch, type SegmentedControlOption } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { GovernorKey, NS } from './locales.ts'
import {
  formatCount, formatFps, formatMegabytes, formatMilliseconds, formatTimestamp, useBrowserMetrics,
} from './metrics.ts'
import type { BrowserMetrics } from './metrics.ts'
import type { RuntimeMonitorError, RuntimeMonitorState } from './monitor.ts'
import type {
  GovernorConfig, RuntimeBudgetStage, RuntimeJobSnapshot, RuntimeMode, RuntimeResourceKind, RuntimeSnapshot,
} from './protocol.ts'
import { NumberSettingField } from './NumberSettingField.tsx'
import css from './RuntimeGovernorPanel.module.css'

/** One hot-applied configuration change submitted with the current revision. */
export type GovernorSettingChange =
  | { readonly field: 'mode'; readonly value: RuntimeMode }
  | { readonly field: 'memoryBudgetEnabled'; readonly value: boolean }
  | { readonly field: 'memoryBudgetMb'; readonly value: number }
  | { readonly field: 'rssWatchdogMb'; readonly value: number }
  | { readonly field: 'jobConcurrency'; readonly value: number | undefined }
  | { readonly field: 'sessionCacheIdleMinutes'; readonly value: number }

/** Injection face the plugin hands the sidebar tab body. */
export interface RuntimeGovernorInjected {
  hooks: {
    monitor: ObservableSnapshot<RuntimeMonitorState>
    settings: ObservableSnapshot<ConfigFormSnapshot<GovernorConfig>>
    connection: ObservableSnapshot<ConnectionState | undefined>
    locale: ObservableSnapshot<{ readonly active: string }>
  }
  attach: () => () => void
  setLive: (live: boolean) => void
  refresh: () => void
  cancelJob: (id: string, owner?: string) => Promise<boolean>
  applySetting: (change: GovernorSettingChange, revision: number | undefined) => Promise<boolean>
}

type PanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<RuntimeGovernorInjected>

/** Complete slot props of the runtime governor tab body. */
export type RuntimeGovernorPanelProps = PanelProps

type ConfigFeedback =
  | { readonly kind: 'saved' }
  | { readonly kind: 'conflict'; readonly change: GovernorSettingChange }
  | { readonly kind: 'error'; readonly change: GovernorSettingChange }

const MODE_LABEL_KEY: Readonly<Record<RuntimeMode, GovernorKey>> = {
  performance: 'mode.performance',
  balanced: 'mode.balanced',
  memory: 'mode.memory',
}

const JOB_STATUS_KEY: Readonly<Record<RuntimeJobSnapshot['status'], GovernorKey>> = {
  running: 'jobs.status.running',
  stopping: 'jobs.status.stopping',
  completed: 'jobs.status.completed',
  killed: 'jobs.status.killed',
  failed: 'jobs.status.failed',
}

const BUDGET_STAGE_KEY: Readonly<Record<RuntimeBudgetStage, GovernorKey>> = {
  normal: 'host.budgetStage.normal',
  trimmed: 'host.budgetStage.trimmed',
  reduced: 'host.budgetStage.reduced',
}

const RESOURCE_KIND_KEY: Readonly<Record<RuntimeResourceKind, GovernorKey>> = {
  cache: 'resource.kind.cache',
  buffer: 'resource.kind.buffer',
}

const ERROR_KEY: Readonly<Record<RuntimeMonitorError, GovernorKey>> = {
  failed: 'snapshot.failed',
  invalid: 'snapshot.invalid',
  forbidden: 'snapshot.forbidden',
}

const MEMORY_BUDGET_MIN = 512
const MEMORY_BUDGET_MAX = 32768
const RSS_WATCHDOG_MAX = 1_048_576
const JOB_CONCURRENCY_MIN = 1
const JOB_CONCURRENCY_MAX = 8
const SESSION_CACHE_IDLE_MIN = 0
const SESSION_CACHE_IDLE_MAX = 1440

function BreakdownRow({ label, value, tone }: {
  readonly label: string
  readonly value: string
  readonly tone?: 'warn' | 'error' | undefined
}): ReactNode {
  return (
    <div className={css.breakdownRow}>
      <dt className={css.breakdownLabel}>{label}</dt>
      <dd className={joinClasses(css.breakdownValue, tone === 'warn' && css.valueWarn, tone === 'error' && css.valueError)}>
        {value}
      </dd>
    </div>
  )
}

function joinClasses(...names: readonly (string | false | undefined)[]): string {
  return names.filter((name): name is string => typeof name === 'string' && name !== '').join(' ')
}

function statusKeyOf(connection: ConnectionState | undefined, monitor: RuntimeMonitorState): GovernorKey {
  if (connection === undefined || connection === 'connecting') return 'status.connecting'
  if (connection !== 'connected') return 'status.offline'
  if (!monitor.live) return 'status.paused'
  if (monitor.error !== undefined) return 'status.error'
  if (monitor.snapshot === undefined) return 'status.loading'
  return 'status.live'
}

function emptyKeyOf(connection: ConnectionState | undefined, monitor: RuntimeMonitorState): GovernorKey {
  if (connection === undefined || connection === 'connecting') return 'empty.loading'
  if (connection !== 'connected') return 'empty.disconnected'
  if (!monitor.live) return 'empty.paused'
  if (monitor.error !== undefined) return 'empty.unavailable'
  return 'empty.loading'
}

function HeapDomValue({ browser, t }: { readonly browser: BrowserMetrics; readonly t: PanelProps['t'] }): ReactNode {
  const heapValue = browser.heapUsedBytes !== undefined && browser.heapLimitBytes !== undefined
    ? t('browser.heapValue', {
      used: formatMegabytes(browser.heapUsedBytes),
      limit: formatMegabytes(browser.heapLimitBytes),
      unit: t('unit.mb'),
    })
    : t('browser.heapUnavailable')
  return (
    <>
      <span className={css.kpiValue}>{heapValue}</span>
      {browser.domNodes !== undefined
        ? <span className={css.kpiDetail}>{t('browser.domValue', { count: formatCount(browser.domNodes) })}</span>
        : null}
    </>
  )
}

function JobRow({ job, cancelling, onCancel, t }: {
  readonly job: RuntimeJobSnapshot
  readonly cancelling: boolean
  readonly onCancel: (job: RuntimeJobSnapshot) => void
  readonly t: PanelProps['t']
}): ReactNode {
  const handleCancel = useCallback(() => { onCancel(job) }, [onCancel, job])
  return (
    <li className={css.jobRow}>
      <div className={css.jobMain}>
        <span className={css.jobLabel}>{job.label}</span>
        <div className={css.jobMeta}>
          <span className={css.tag}>{job.kind}</span>
          <span className={joinClasses(
            css.tag,
            job.status === 'running' && css.tagLive,
            job.status === 'stopping' && css.tagWarn,
            job.status === 'failed' && css.tagError,
          )}>
            {t(JOB_STATUS_KEY[job.status])}
          </span>
          {job.owner !== undefined
            ? <span className={css.metaText}>{t('jobs.owner', { owner: job.owner })}</span>
            : null}
        </div>
        {job.progress !== undefined
          ? <p className={css.progressText}>{t('jobs.progress', { progress: job.progress })}</p>
          : null}
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={cancelling}
        aria-label={t('jobs.cancelAria', { label: job.label })}
        onClick={handleCancel}
      >
        {cancelling ? t('jobs.cancelling') : t('jobs.cancel')}
      </Button>
    </li>
  )
}

function SnapshotSections({ snapshot, browser, language, t, onCancel, cancelling, cancelFailure, cancelOutcome }: {
  readonly snapshot: RuntimeSnapshot
  readonly browser: BrowserMetrics
  readonly language: string
  readonly t: PanelProps['t']
  readonly onCancel: (job: RuntimeJobSnapshot) => void
  readonly cancelling: readonly string[]
  readonly cancelFailure: RuntimeMonitorState['cancelFailure']
  readonly cancelOutcome: RuntimeMonitorState['cancelOutcome']
}): ReactNode {
  const overviewId = useId()
  const memoryId = useId()
  const jobsId = useId()
  const providersId = useId()
  const hostId = useId()
  const resourcesTotals = snapshot.resources.reduce((total, resource) => ({
    entries: total.entries + resource.entries,
    pinned: total.pinned + resource.pinned,
    bytes: total.bytes + resource.bytes,
  }), { entries: 0, pinned: 0, bytes: 0 })
  const failedJob = cancelFailure === undefined
    ? undefined
    : snapshot.jobs.active.find(job => job.id === cancelFailure.jobId)
  const failedJobLabel = failedJob?.label ?? cancelFailure?.jobId ?? ''
  const turnP95 = snapshot.turns.p95Ms
  return (
    <>
      <section className={css.section} aria-labelledby={overviewId}>
        <h3 id={overviewId} className={css.sectionTitle}>{t('overview.title')}</h3>
        <ul className={css.kpiGrid} aria-labelledby={overviewId}>
          <li className={css.kpiCard}>
            <span className={css.kpiLabel}>{t('kpi.hostRss')}</span>
            <span className={css.kpiValue}>{formatMegabytes(snapshot.memory.rssBytes)} {t('unit.mb')}</span>
            {snapshot.watchdog.triggered
              ? <span className={joinClasses(css.kpiDetail, css.valueWarn)}>{t('host.watchdogTriggered')}</span>
              : null}
          </li>
          <li className={css.kpiCard}>
            <span className={css.kpiLabel}>{t('kpi.browser')}</span>
            <HeapDomValue browser={browser} t={t} />
          </li>
          <li className={css.kpiCard}>
            <span className={css.kpiLabel}>{t('kpi.jobs')}</span>
            <span className={css.kpiValue}>{t('kpi.jobsValue', {
              active: formatCount(snapshot.jobs.activeCount),
              limit: formatCount(snapshot.policy.jobConcurrency),
            })}</span>
          </li>
          <li className={css.kpiCard}>
            <span className={css.kpiLabel}>{t('kpi.turnP95')}</span>
            <span className={css.kpiValue}>{turnP95 !== undefined ? `${formatMilliseconds(turnP95)} ${t('unit.ms')}` : t('metrics.noSamples')}</span>
            {turnP95 !== undefined
              ? <span className={css.kpiDetail}>{t('kpi.turnSamples', { count: formatCount(snapshot.turns.samples) })}</span>
              : null}
          </li>
          <li className={css.kpiCard}>
            <span className={css.kpiLabel}>{t('kpi.fpsP50')}</span>
            <span className={css.kpiValue}>{browser.frameSamples > 0 ? `${formatFps(browser.fps50)} ${t('unit.fps')}` : t('browser.fpsPending')}</span>
            <span className={css.kpiDetail}>{t('browser.fpsHint')}</span>
          </li>
          <li className={css.kpiCard}>
            <span className={css.kpiLabel}>{t('kpi.droppedFrames')}</span>
            <span className={joinClasses(css.kpiValue, browser.droppedFrames > 0 && css.valueWarn)}>
              {formatCount(browser.droppedFrames)}
            </span>
            <span className={css.kpiDetail}>{t('kpi.droppedFramesHint')}</span>
          </li>
        </ul>
        <dl className={css.breakdown}>
          <BreakdownRow
            label={t('browser.fpsP95')}
            value={browser.frameSamples > 0 ? `${formatFps(browser.fps95)} ${t('unit.fps')}` : t('browser.fpsPending')}
          />
          <BreakdownRow
            label={t('browser.frameSamples')}
            value={t('browser.frameSamplesValue', { count: formatCount(browser.frameSamples) })}
          />
        </dl>
      </section>

      <section className={css.section} aria-labelledby={memoryId}>
        <h3 id={memoryId} className={css.sectionTitle}>{t('memory.title')}</h3>
        <dl className={css.breakdown}>
          <BreakdownRow label={t('memory.rss')} value={`${formatMegabytes(snapshot.memory.rssBytes)} ${t('unit.mb')}`} />
          <BreakdownRow label={t('memory.heap')} value={t('memory.heapValue', {
            used: formatMegabytes(snapshot.memory.heapUsedBytes),
            total: formatMegabytes(snapshot.memory.heapTotalBytes),
            unit: t('unit.mb'),
          })} />
          <BreakdownRow label={t('memory.external')} value={`${formatMegabytes(snapshot.memory.externalBytes)} ${t('unit.mb')}`} />
          <BreakdownRow label={t('memory.arrayBuffers')} value={`${formatMegabytes(snapshot.memory.arrayBufferBytes)} ${t('unit.mb')}`} />
          <BreakdownRow label={t('memory.heapLimit')} value={`${formatMegabytes(snapshot.memory.heapLimitBytes)} ${t('unit.mb')}`} />
          <BreakdownRow label={t('memory.resources')} value={t('memory.resourcesValue', {
            entries: formatCount(resourcesTotals.entries),
            pinned: formatCount(resourcesTotals.pinned),
            bytes: formatMegabytes(resourcesTotals.bytes),
            unit: t('unit.mb'),
          })} />
        </dl>
        {snapshot.resources.length === 0
          ? <p className={css.empty}>{t('memory.resourcesEmpty')}</p>
          : (
            <ul className={css.resourceList}>
              {snapshot.resources.map(resource => (
                <li key={resource.id} className={css.resourceRow}>
                  <span className={css.resourceName}>{resource.id}</span>
                  <span className={css.tag}>{t(RESOURCE_KIND_KEY[resource.kind])}</span>
                  <span className={css.metaText}>{t('memory.resourcesRow', {
                    entries: formatCount(resource.entries),
                    pinned: formatCount(resource.pinned),
                  })}</span>
                  <span className={css.resourceBytes}>{formatMegabytes(resource.bytes)} {t('unit.mb')}</span>
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className={css.section} aria-labelledby={hostId}>
        <h3 id={hostId} className={css.sectionTitle}>{t('host.title')}</h3>
        <dl className={css.breakdown}>
          <BreakdownRow label={t('host.mode')} value={t(MODE_LABEL_KEY[snapshot.mode])} />
          <BreakdownRow label={t('host.budgetStage')} value={t(BUDGET_STAGE_KEY[snapshot.budget.stage])} tone={snapshot.budget.stage === 'normal' ? undefined : 'warn'} />
          <BreakdownRow label={t('host.budgetLimit')} value={snapshot.budget.enabled && snapshot.budget.limitBytes !== undefined
            ? `${formatMegabytes(snapshot.budget.limitBytes)} ${t('unit.mb')}`
            : t('host.budgetDisabled')} />
          <BreakdownRow label={t('host.watchdog')} value={snapshot.watchdog.thresholdBytes > 0
            ? `${formatMegabytes(snapshot.watchdog.thresholdBytes)} ${t('unit.mb')}`
            : t('host.watchdogDisabled')} />
          <BreakdownRow label={t('host.watchdogState')} value={t(snapshot.watchdog.triggered ? 'host.watchdogTriggered' : 'host.watchdogNotTriggered')} tone={snapshot.watchdog.triggered ? 'warn' : undefined} />
          <BreakdownRow label={t('host.gc')} value={t(snapshot.gc.available ? 'host.gcAvailable' : 'host.gcUnavailable')} />
          <BreakdownRow label={t('host.gcLastAt')} value={snapshot.gc.lastAt !== undefined ? formatTimestamp(snapshot.gc.lastAt, language) : t('host.gcNever')} />
        </dl>
      </section>

      <section className={css.section} aria-labelledby={jobsId}>
        <h3 id={jobsId} className={css.sectionTitle}>{t('jobs.title')}</h3>
        {cancelFailure !== undefined
          ? (
            <p role="alert" className={css.errorText}>
              {t('jobs.cancelFailed', { label: failedJobLabel })}
            </p>
          )
          : null}
        {cancelOutcome !== undefined
          ? (
            <p role="status" className={css.muted}>
              {t(cancelOutcome.outcome === 'requested' ? 'jobs.outcome.requested' : 'jobs.outcome.alreadyFinished')}
            </p>
          )
          : null}
        {snapshot.jobs.active.length === 0
          ? <p className={css.empty}>{t('jobs.empty')}</p>
          : (
            <ul className={css.jobList}>
              {snapshot.jobs.active.map(job => (
                <JobRow
                  key={job.id}
                  job={job}
                  cancelling={cancelling.includes(job.id)}
                  onCancel={onCancel}
                  t={t}
                />
              ))}
            </ul>
          )}
      </section>

      <section className={css.section} aria-labelledby={providersId}>
        <h3 id={providersId} className={css.sectionTitle}>{t('providers.title')}</h3>
        <p className={css.metaText}>{t('providers.total', { count: formatCount(snapshot.llm.active) })}</p>
        <p className={css.note}>{t('providers.note')}</p>
        {snapshot.llm.byProvider.length === 0
          ? <p className={css.empty}>{t('providers.empty')}</p>
          : (
            <ul className={css.providerList}>
              {snapshot.llm.byProvider.map(provider => (
                <li key={provider.provider} className={css.providerRow}>
                  <span className={css.providerName}>{provider.provider}</span>
                  <span className={css.providerCount}>{formatCount(provider.active)}</span>
                </li>
              ))}
            </ul>
          )}
      </section>
    </>
  )
}

/**
 * Runtime governor sidebar tab body.
 * @param props - framework shares and the registered injection face.
 * @returns the diagnostics panel.
 */
export function RuntimeGovernorPanel({
  t, useMonitor, useSettings, useConnection, useLocale,
  attach, setLive, refresh, cancelJob, applySetting,
}: PanelProps): ReactNode {
  const monitor = useMonitor(value => value)
  const settingsSnapshot = useSettings(value => value)
  const connection = useConnection(value => value)
  const language = useLocale(value => value.active)
  const browser = useBrowserMetrics(monitor.live)
  const baseId = useId()
  const liveHintId = `${baseId}-live-hint`
  const configTitleId = `${baseId}-config-title`
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const [feedback, setFeedback] = useState<ConfigFeedback | null>(null)
  useEffect(() => attach(), [attach])

  const snapshot = monitor.snapshot
  const connected = connection === 'connected'
  const config = settingsSnapshot.value
  const configReady = settingsSnapshot.status === 'ready' && config !== undefined
  const writable = settingsSnapshot.writable
  const statusKey = statusKeyOf(connection, monitor)
  const emptyKey = emptyKeyOf(connection, monitor)

  const submit = useCallback(async (change: GovernorSettingChange): Promise<void> => {
    if (pendingRef.current) return
    pendingRef.current = true
    setPending(true)
    setFeedback(null)
    try {
      const accepted = await applySetting(change, settingsSnapshot.revision)
      setFeedback(accepted ? { kind: 'saved' } : { kind: 'conflict', change })
    } catch {
      setFeedback({ kind: 'error', change })
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }, [applySetting, settingsSnapshot.revision])

  const modeOptions: readonly SegmentedControlOption<RuntimeMode>[] = [
    { value: 'performance', label: t('mode.performance') },
    { value: 'balanced', label: t('mode.balanced') },
    { value: 'memory', label: t('mode.memory') },
  ]
  const handleCancel = useCallback((job: RuntimeJobSnapshot): void => {
    void cancelJob(job.id, job.owner)
  }, [cancelJob])
  const handleLiveChange = useCallback((next: boolean): void => { setLive(next) }, [setLive])
  const handleModeChange = useCallback((next: RuntimeMode): void => {
    void submit({ field: 'mode', value: next })
  }, [submit])
  const handleBudgetToggle = useCallback((next: boolean): void => {
    void submit({ field: 'memoryBudgetEnabled', value: next })
  }, [submit])
  const handleBudgetMbCommit = useCallback((value: number | undefined): void => {
    if (value !== undefined) void submit({ field: 'memoryBudgetMb', value })
  }, [submit])
  const handleWatchdogCommit = useCallback((value: number | undefined): void => {
    if (value !== undefined) void submit({ field: 'rssWatchdogMb', value })
  }, [submit])
  const handleConcurrencyCommit = useCallback((value: number | undefined): void => {
    void submit({ field: 'jobConcurrency', value })
  }, [submit])
  const handleCacheIdleCommit = useCallback((value: number | undefined): void => {
    if (value !== undefined) void submit({ field: 'sessionCacheIdleMinutes', value })
  }, [submit])
  const retryChange = feedback !== null && feedback.kind !== 'saved' ? feedback.change : undefined
  const handleRetry = useCallback((): void => {
    if (retryChange !== undefined) void submit(retryChange)
  }, [retryChange, submit])

  return (
    <div className={css.root}>
      <div className={css.scroll}>
        <header className={css.header}>
          <div className={css.titleRow}>
            <span className={css.titleIcon} aria-hidden="true"><IconGaugeOutlineRegular size={16} /></span>
            <h2 className={css.title}>{t('title')}</h2>
          </div>
          <div className={css.liveRow}>
            <div className={css.liveText}>
              <span className={css.fieldLabel}>{t('live.label')}</span>
              <span role="status" className={joinClasses(css.statusText, monitor.error !== undefined && css.valueError)}>
                {t(statusKey)}
              </span>
            </div>
            <Switch
              checked={monitor.live}
              label={t('live.label')}
              describedBy={liveHintId}
              onChange={handleLiveChange}
            />
          </div>
          <p id={liveHintId} className={css.hint}>{t('live.hint')}</p>
          {monitor.updatedAt !== undefined
            ? <p className={css.updated}>{t('updatedAt', { time: formatTimestamp(monitor.updatedAt, language) })}</p>
            : null}
        </header>

        {!connected && connection !== undefined && connection !== 'connecting' && snapshot !== undefined
          ? <p role="status" className={css.notice}>{t('snapshot.stale')}</p>
          : null}

        {connected && monitor.error !== undefined
          ? (
            <div role="alert" className={css.errorBox}>
              <p className={css.errorText}>{t(ERROR_KEY[monitor.error])}</p>
              {monitor.errorCode !== undefined ? <code className={css.code}>{monitor.errorCode}</code> : null}
              <Button size="sm" variant="outline" onClick={refresh}>{t('action.retry')}</Button>
            </div>
          )
          : null}

        <section className={css.section} aria-labelledby={configTitleId}>
          <h3 id={configTitleId} className={css.sectionTitle}>{t('config.title')}</h3>
          {!configReady && settingsSnapshot.status === 'loading'
            ? <p role="status" className={css.muted}>{t('config.loading')}</p>
            : null}
          {!configReady && settingsSnapshot.status === 'unavailable'
            ? <p role="status" className={css.muted}>{t('config.unavailable')}</p>
            : null}
          {configReady
            ? (
              <div className={css.configStack}>
                <div className={css.field}>
                  <span className={css.fieldLabel}>{t('config.mode')}</span>
                  <SegmentedControl
                    id={`${baseId}-mode`}
                    value={config.mode}
                    options={modeOptions}
                    label={t('config.mode')}
                    disabled={!writable || pending}
                    onChange={handleModeChange}
                  />
                  <p className={css.hint}>{t('config.mode.hint')}</p>
                </div>
                <div className={css.switchField}>
                  <div className={css.switchText}>
                    <span className={css.fieldLabel}>{t('config.memoryBudget')}</span>
                    <p id={`${baseId}-budget-hint`} className={css.hint}>{t('config.memoryBudget.hint')}</p>
                  </div>
                  <Switch
                    checked={config.memoryBudgetEnabled}
                    label={t('config.memoryBudget')}
                    describedBy={`${baseId}-budget-hint`}
                    disabled={!writable || pending}
                    onChange={handleBudgetToggle}
                  />
                </div>
                <NumberSettingField
                  key={`budget-${config.memoryBudgetMb}`}
                  id={`${baseId}-budget-mb`}
                  label={t('config.memoryBudgetMb')}
                  hint={t('config.memoryBudgetMb.hint')}
                  value={config.memoryBudgetMb}
                  min={MEMORY_BUDGET_MIN}
                  max={MEMORY_BUDGET_MAX}
                  unit={t('unit.mb')}
                  disabled={!writable || pending}
                  invalidText={t('config.invalidRequired', { min: MEMORY_BUDGET_MIN, max: MEMORY_BUDGET_MAX })}
                  onCommit={handleBudgetMbCommit}
                />
                <NumberSettingField
                  key={`watchdog-${config.rssWatchdogMb}`}
                  id={`${baseId}-watchdog-mb`}
                  label={t('config.rssWatchdogMb')}
                  hint={t('config.rssWatchdogMb.hint')}
                  value={config.rssWatchdogMb}
                  min={0}
                  max={RSS_WATCHDOG_MAX}
                  unit={t('unit.mb')}
                  disabled={!writable || pending}
                  invalidText={t('config.invalidRequired', { min: 0, max: RSS_WATCHDOG_MAX })}
                  onCommit={handleWatchdogCommit}
                />
                <NumberSettingField
                  key={`idle-${config.sessionCacheIdleMinutes}`}
                  id={`${baseId}-session-cache-idle`}
                  label={t('config.sessionCacheIdleMinutes')}
                  hint={t('config.sessionCacheIdleMinutes.hint')}
                  value={config.sessionCacheIdleMinutes}
                  min={SESSION_CACHE_IDLE_MIN}
                  max={SESSION_CACHE_IDLE_MAX}
                  unit={t('unit.minutes')}
                  disabled={!writable || pending}
                  invalidText={t('config.invalidRequired', { min: SESSION_CACHE_IDLE_MIN, max: SESSION_CACHE_IDLE_MAX })}
                  onCommit={handleCacheIdleCommit}
                />
                <div className={css.advanced}>
                  <h4 className={css.subTitle}>{t('config.advanced')}</h4>
                  <NumberSettingField
                    key={`concurrency-${config.jobConcurrency ?? 'unset'}`}
                    id={`${baseId}-job-concurrency`}
                    label={t('config.jobConcurrency')}
                    hint={t('config.jobConcurrency.hint')}
                    value={config.jobConcurrency}
                    min={JOB_CONCURRENCY_MIN}
                    max={JOB_CONCURRENCY_MAX}
                    unit={t('unit.jobs')}
                    optional
                    disabled={!writable || pending}
                    invalidText={t('config.invalidOptional', { min: JOB_CONCURRENCY_MIN, max: JOB_CONCURRENCY_MAX })}
                    onCommit={handleConcurrencyCommit}
                  />
                </div>
                {!writable
                  ? <p role="status" className={css.muted}>{t('config.readOnly')}</p>
                  : null}
                {pending
                  ? <p role="status" className={css.muted}>{t('config.saving')}</p>
                  : null}
                {feedback?.kind === 'saved'
                  ? <p role="status" className={css.saved}>{t('config.saved')}</p>
                  : null}
                {feedback !== null && feedback.kind !== 'saved'
                  ? (
                    <div role="alert" className={css.errorBox}>
                      <p className={css.errorText}>{t(feedback.kind === 'conflict' ? 'config.conflict' : 'config.error')}</p>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending || !writable}
                        onClick={handleRetry}
                      >
                        {t('action.retry')}
                      </Button>
                    </div>
                  )
                  : null}
              </div>
            )
            : null}
        </section>

        {snapshot === undefined
          ? <p className={css.emptyState} role="status">{t(emptyKey)}</p>
          : (
            <SnapshotSections
              snapshot={snapshot}
              browser={browser}
              language={language}
              t={t}
              onCancel={handleCancel}
              cancelling={monitor.cancelling}
              cancelFailure={monitor.cancelFailure}
              cancelOutcome={monitor.cancelOutcome}
            />
          )}
      </div>
    </div>
  )
}
