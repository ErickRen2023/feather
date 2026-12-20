import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  cpSync,
  mkdirSync,
  writeFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import type { nativeSession } from './desktop'
import type { Build } from '../src/workspace/maven'
import type { JavaSource, LibraryEntry } from '../src/language/java'
import type { Issue } from '../src/language/model'

export function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
export const pom = (id: string, body = '', version = '1') => `<project>
<modelVersion>4.0.0</modelVersion>
<groupId>feather.it</groupId><artifactId>${id}</artifactId><version>${version}</version>
${body}
</project>`
export const dep = (id: string, version = '1', extra = '') => `<dependency>
<groupId>feather.it</groupId>
<artifactId>${id}</artifactId>
${version ? `<version>${version}</version>` : ''}${extra}
</dependency>`
export const lombok =
  '<dependency><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId><version>1.18.30</version><scope>provided</scope></dependency>'

export function fixture() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'feather-maven-')))
  const folder = join(tmp, 'project'),
    config = join(tmp, 'config'),
    repository = join(tmp, 'local')
  const settings = join(tmp, 'settings.xml')
  mkdirSync(folder)
  const seed = process.env.FEATHER_TEST_SEED
  if (seed)
    cpSync(seed, repository, {
      recursive: true,
      filter: (path) => !path.startsWith(join(seed, 'feather')),
    })
  put(settings, '<settings/>')
  const home = process.env.FEATHER_TEST_MAVEN_HOME ?? ''
  put(join(config, 'maven.json'), JSON.stringify({ home, settings, repository }))
  return {
    tmp,
    folder,
    config,
    repository,
    settings,
    home,
    remove: () => rmSync(tmp, { recursive: true, force: true }),
  }
}
type Result = { status: string; log: string[]; model: { projects: Build[] } }
type Report = {
  issues: Issue[]
  target: JavaSource | null
  related: [number, number] | null
  entries: LibraryEntry[]
  resolved: boolean
}
export function api(native: ReturnType<typeof nativeSession>) {
  function mv<T = Result>(kind: string, args: object = {}) {
    return native.request<T>('maven_action', { request: { kind, ...args } })
  }
  function java(path: string, text: string, word?: string, context?: string) {
    if (word && !text.includes(word)) throw Error('Missing test token ' + word)
    return native.request<Report>('java_analyze', {
      query: { path, text, context, pos: word ? text.indexOf(word) + 1 : null },
    })
  }
  function library(operation: string, context: string, path = '') {
    return native.request<Report>('java_analyze', { query: { operation, path, context } })
  }
  return { mv, java, library }
}

// A real password-protected Maven repository, bound only to loopback. Its
// artifacts are compiled here. Requests for public plugins still go to Central.
export async function privateRepository(tmp: string) {
  const repo = join(tmp, 'private')
  const make = (id: string, version: string, source: string, extra = '', sources = true) => {
    const file = join(repo, 'feather/it', id, version, id + '-' + version)
    const dir = join(tmp, id + version)
    const name = 'example/' + id + '.java'
    put(file + '.pom', pom(id, extra, version))
    put(join(dir, name), 'package example; public class ' + id + ' { ' + source + ' }')
    execFileSync('javac', ['--release', '11', '-proc:none', '-d', '.', name], { cwd: dir })
    execFileSync('jar', ['cf', file + '.jar', 'example/' + id + '.class'], { cwd: dir })
    if (sources) execFileSync('jar', ['cf', file + '-sources.jar', name], { cwd: dir })
  }
  make('Text', '1', 'public static String value(){return "v1";}')
  make('Text', '2', 'public static String value(){return "v2";}')
  make(
    'Tools',
    '1',
    'public String hello() { return "hello"; }',
    '<dependencies>' + dep('Text', '2') + '</dependencies>',
  )
  make('Binary', '1', 'public String greet(String s){return s.trim();}', '', false)
  make('TestOnly', '1', 'public void check(){}')
  put(
    join(repo, 'feather/it/bom/1/bom-1.pom'),
    pom(
      'bom',
      '<packaging>pom</packaging><dependencyManagement><dependencies>' +
        dep('Tools') +
        '</dependencies></dependencyManagement>',
    ),
  )
  const password = randomUUID(),
    username = 'feather-' + randomUUID()
  const requested = new Set<string>()
  const server = createServer((req, res) => {
    if (
      req.headers.authorization !==
      'Basic ' + Buffer.from(username + ':' + password).toString('base64')
    ) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="Feather"' }).end()
      return
    }
    const url = req.url!
    requested.add(url)
    const path = join(repo, url)
    if (!path.startsWith(repo + sep) || !url.startsWith('/feather/it/') || !existsSync(path)) {
      res.writeHead(404).end()
      return
    }
    res.end(readFileSync(path))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No test repository')
  const base = 'http://127.0.0.1:' + address.port
  const xml = `<settings>
  <mirrors><mirror><id>isolated</id><url>${base}</url><mirrorOf>*,!central</mirrorOf></mirror></mirrors>
  <servers><server><id>isolated</id><username>${username}</username><password>${password}</password></server></servers>
  <profiles><profile><id>internal</id></profile></profiles>
  <activeProfiles><activeProfile>internal</activeProfile></activeProfiles>
  </settings>`
  return { username, password, xml, requested, close: () => server.close() }
}
