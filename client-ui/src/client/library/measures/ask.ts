/**
 * Opening a conversation and the data-source page from 度量与映射.
 * The client plugin binds the real services; until then the buttons report an error.
 */
import { reloadCached } from '../data/cache.ts'

/** Sends the first message of a new conversation and opens it. */
export type StartChat = (text: string) => Promise<void>

let startChat: StartChat | undefined
let openSources: (() => void) | undefined

/** Register the new-conversation sender (client plugin body). */
export function bindStartChat(fn: StartChat): void {
  startChat = fn
}

let openMappingsFn: (() => void) | null = null

/** Register the switch to 度量与映射 (the 指标库 page), for pages without the workbench navigation (数据源). */
export function bindOpenMappings(fn: () => void): void {
  openMappingsFn = fn
}

/**
 * Switch to 度量与映射.
 * @throws when the switch is not registered.
 */
export function openMappingsPage(): void {
  if (!openMappingsFn) throw new Error('度量与映射页面打不开')
  openMappingsFn()
}

/** Register the sidebar switch to 数据源. */
export function bindOpenDataSources(fn: () => void): void {
  openSources = fn
}

/**
 * Open a new conversation and send `text`.
 * @param text - the first message.
 * @throws when the session service is not available, or the send failed.
 */
export async function askAssistant(text: string): Promise<void> {
  if (!startChat) throw new Error('会话服务不可用，无法新开对话')
  await startChat(text)
}

/**
 * Switch the sidebar to 数据源.
 * @throws when the panel cannot be selected.
 */
export function openDataSources(): void {
  if (!openSources) throw new Error('数据源页面打不开')
  openSources()
}

/** Drop the caches the mapping page, the 字段映射 card, and the 映射验证 gate read. */
export function refreshMappingViews(): void {
  reloadCached('mappings')
  reloadCached('datasource:')
}
