// Shared assembly for the read-family toolview rows (`read`, `read_image`).
//
// Both rows are the same single-file card row: the browse icon in the shared
// ToolRow chrome, the args-derived summary as an openable host path or safe URL,
// no args body (the target link is the only args interaction), and one result-side
// card as the collapsed-by-default body. Only which card material they carry
// differs, so the row assembly lives here once instead of being copied per tool.

import type { ReactNode } from 'react'
import { IconBrowseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ContextMenuBindings } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { ToolFileInjected } from '../file-menu.ts'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '../../contract/slots.ts'
import { toolRowModel } from '../models/tool-call-model.ts'
import { ToolRow, type ToolRowProps } from '../components/ToolRow.tsx'

/** Full row props of a read-family toolview: the runtime share plus its locale seat. */
export type ReadFamilyRowProps = ToolCallViewProps & ToolFileInjected & { t: ToolRowProps['t'] }

/** read_image row props: the runtime share, the declared image child slot, and the locale seat. */
export type ReadImageRowProps = ReadFamilyRowProps & PropsRenderSlots<'tool.call.images'>

/**
 * The card material one read-family row contributes: exactly the ToolRow card
 * props that row owns. `read` supplies `read` and the line its call named;
 * `read_image` supplies `image` together with the slot dispatcher and loader
 * that draw it, plus a safe external `href` when its call names a URL.
 */
export type ReadFamilyCard = Pick<ToolRowProps, 'read' | 'image' | 'renderSlot' | 'loadImage' | 'filePathLine' | 'href'>

/**
 * Compose a read-family row: the shared chrome and model-derived fields, plus the
 * caller's card material.
 * @param props - the toolview runtime share and locale seat.
 * @param card - the card props this row owns.
 * @param getTriggerProps - ordinary menu bindings supplied by the toolview Slot.
 * @returns the assembled ToolRow.
 */
export function readFamilyRow(
  { toolName, block, cwd, home, openFile, resolveFilePath, sessionId, inspect, useDisclosure, t }: ReadFamilyRowProps,
  card: ReadFamilyCard,
  getTriggerProps: ContextMenuBindings['getTriggerProps'],
): ReactNode {
  const model = toolRowModel(toolName, block, cwd, home)
  const { href, ...cardProps } = card
  // A URL row links externally and never opens a local file, even when a
  // malformed call carries both targets.
  const path = href === undefined ? model.filePath : undefined
  return (
    <ToolRow
      fileContextMenuProps={getTriggerProps(path === undefined ? undefined : () => ({
        kind: 'file', value: { sessionId, path: resolveFilePath(path),
          ...(card.filePathLine === undefined ? {} : { line: card.filePathLine }) },
      }))}
      urlContextMenuProps={getTriggerProps(href === undefined ? undefined : { kind: 'url', value: { sessionId, url: href } })}
      useDisclosure={useDisclosure}
      t={t}
      variant={model.variant}
      toolName={toolName}
      icon={<IconBrowseOutlineRegular size={14} />}
      title={t(model.titleKey)}
      summary={model.summary}
      bodyRaw={null}
      output={model.output}
      errorSummary={model.errorSummary}
      {...cardProps}
      state={model.state}
      filePath={path}
      href={href}
      onOpenFile={path === undefined ? undefined : openFile}
      inspect={inspect}
    />
  )
}
