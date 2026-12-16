import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Issue, Location } from './model'

export type Jdk = { home: string; version: string; custom: boolean; sources: boolean }
export type JavaSource = Location & { text: string }
type Report = { issues: Issue[]; target: JavaSource | null }

export function jdk(action: 'status' | 'select' | 'auto') {
  return invoke<Jdk | null>('java_jdk', { action })
}

export function analyzeJava(id: number | undefined, path: string, text: string, pos?: number) {
  if (!isTauri()) return null
  return invoke<Report | null>('java_analyze', { id: id ?? null, path, text, pos: pos ?? null })
}
