import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Suggestion, Issue, Location } from './model'

export type Jdk = {
  home: string
  display: string
  name: string
  release: number | null
  info: { version: string; major: number; vendor: string; sources: boolean } | null
}
export type JavaSettings = {
  active: string | null
  current: string | null
  entries: Jdk[]
  releases: number[]
  error: string | null
}
export type JdkRequest =
  | { kind: 'status' | 'add' | 'scan' }
  | { kind: 'download'; version: number }
  | { kind: 'use'; home: string | null }
  | { kind: 'standard'; home: string; release: number | null }
  | { kind: 'rename'; home: string; name: string }
  | { kind: 'remove'; home: string }
export type JavaSource = Location & { text: string }
type Report = {
  locations: Location[]
  completions: Suggestion[]
  hover: string
  signature: string
  active: number
  issues: Issue[]
  target: JavaSource | null
  entries: LibraryEntry[]
  related: [number, number] | null
  resolved: boolean
}

export function jdk(request: JdkRequest) {
  return invoke<JavaSettings>('java_jdk', { request })
}

export function analyzeJava(
  id: number | undefined,
  path: string,
  text: string,
  pos?: number,
  context?: string,
  operation:
    'analyze' | 'complete' | 'hover' | 'signature' | 'references' | 'implementation' = 'analyze',
  snapshots?: Record<string, string>,
) {
  if (!isTauri()) return null
  return invoke<Report | null>('java_analyze', {
    id: id ?? null,
    query: { path, text, pos: pos ?? null, context, operation, snapshots },
  })
}

export type LibraryEntry = { path: string; name: string; folder: boolean; sources: boolean }
export function library(
  id: number,
  context: string,
  operation: 'roots' | 'children' | 'open' | 'kotlinSources',
  path = '',
) {
  return invoke<Report | null>('java_analyze', { id, query: { operation, context, path } })
}
