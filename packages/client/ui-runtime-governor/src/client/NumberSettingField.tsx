/** Localized whole-number field for hot-applied governor settings. */

import { useState, type ReactNode } from 'react'
import css from './RuntimeGovernorPanel.module.css'

/** Props for one numeric governor setting input. */
export interface NumberSettingFieldProps {
  readonly id: string
  readonly label: string
  readonly hint: string
  readonly value: number | undefined
  readonly min: number
  readonly max: number
  readonly unit: string
  readonly optional?: boolean
  readonly disabled?: boolean
  readonly invalidText: string
  /** @param next - validated whole number, or undefined when an optional field is cleared. */
  readonly onCommit: (next: number | undefined) => void
}

/**
 * Render a whole-number setting that commits on blur or Enter.
 * @param props - field copy, bounds, current value, and commit callback.
 * @returns the labeled input row.
 */
export function NumberSettingField({
  id, label, hint, value, min, max, unit, optional = false, disabled = false, invalidText, onCommit,
}: NumberSettingFieldProps): ReactNode {
  const [draft, setDraft] = useState(value === undefined ? '' : String(value))
  const [invalid, setInvalid] = useState(false)
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const commit = (): void => {
    const trimmed = draft.trim()
    if (trimmed === '') {
      if (optional) {
        setInvalid(false)
        if (value !== undefined) onCommit(undefined)
        return
      }
      setInvalid(true)
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    if (parsed !== value) onCommit(parsed)
  }
  return (
    <div className={css.field}>
      <label htmlFor={id} className={css.fieldLabel}>{label}</label>
      <p id={hintId} className={css.hint}>{hint}</p>
      <div className={css.inputRow}>
        <input
          id={id}
          className={css.input}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={draft}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${hintId} ${errorId}` : hintId}
          onChange={(event) => {
            setDraft(event.currentTarget.value)
            if (invalid) setInvalid(false)
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            commit()
          }}
        />
        <span className={css.unit}>{unit}</span>
      </div>
      {invalid ? <p id={errorId} role="alert" className={css.errorText}>{invalidText}</p> : null}
    </div>
  )
}
