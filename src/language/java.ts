import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Issue, Location } from './model'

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
  | { kind: 'use'; home: string | null }
  | { kind: 'standard'; home: string; release: number | null }
  | { kind: 'rename'; home: string; name: string }
  | { kind: 'remove'; home: string }
export type JavaSource = Location & { text: string }
type Report = { issues: Issue[]; target: JavaSource | null }

export function jdk(request: JdkRequest) {
  return invoke<JavaSettings>('java_jdk', { request })
}

export function analyzeJava(id: number | undefined, path: string, text: string, pos?: number) {
  if (!isTauri()) return null
  return invoke<Report | null>('java_analyze', { id: id ?? null, path, text, pos: pos ?? null })
}
