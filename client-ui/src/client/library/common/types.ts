import type { PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkbenchStore } from '../../store.ts'

/** Props every library view receives: the shared view-state store. */
export type ViewProps = PropsStore<WorkbenchStore>
