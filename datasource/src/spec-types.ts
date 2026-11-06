// The parts of the assessment spec (engine/src/spec/types.ts, docs/assessment-spec.md) the binding loader reads.
// Copied structurally: this package does not depend on @dsa/engine. Keep in step with the engine types.

export interface SpecAttribute {
  id: string
  type?: 'text' | 'number' | 'date'
  values?: string[]
  default?: string
}

export interface SpecMeasure {
  id: string
  name: string
  grain: 'month' | 'day'
  monthly?: 'sum' | 'avg' | 'last' | 'none'
  window?: { from: string; to: string }
  previous?: boolean
}

export interface SpecParam {
  id: string
  origin: 'scheme' | 'issued' | 'pending'
  per?: 'entity' | 'all'
}

export interface SpecFact {
  id: string
  grain: 'month' | 'day' | 'all'
  type: 'text' | 'number' | 'boolean' | 'date'
  values?: string[]
  origin: 'data' | 'manual'
}

export interface AssessmentSpec {
  scheme: { versionId?: string; range: { from: string; to: string }; scope: { entity?: string; values: string[] }; [k: string]: unknown }
  entity: { attributes: SpecAttribute[]; [k: string]: unknown }
  inputs: { measures?: SpecMeasure[]; params?: SpecParam[]; facts?: SpecFact[] }
  [k: string]: unknown
}

export interface SpecObjectInput {
  id: string
  name?: string
  attributes: Record<string, string | number | null>
  measures: Record<string, number | null>
  params?: Record<string, number | string | null>
  facts?: Record<string, unknown>
  days?: Array<{ date: string; measures: Record<string, number | null>; facts?: Record<string, unknown> }>
  previous?: { measures?: Record<string, number | null>; nodes?: Record<string, unknown> }
}

export interface SpecRunInput {
  versionId: string
  objects: SpecObjectInput[]
  params?: Record<string, number | string | null>
  facts?: Record<string, unknown>
}
