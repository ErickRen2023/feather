import { test, expect } from '@playwright/test'
import {
  mkdtempSync,
  writeFileSync,
  realpathSync,
  rmSync,
  mkdirSync,
  readFileSync,
  chmodSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, nativeSession } from './desktop'

import { at, current, destination, editor, sample } from './reading-ui'
import type { Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { linked } from './reading-fixtures'
import { pathToFileURL } from 'node:url'
import { fixture, type Hit } from './native-fixture'

test.beforeAll(buildBridge)
test('cannot address arbitrary files or run a server before trust or after cancellation', async () => {
  const f = fixture('rust', { 'main.rs': 'fn main(){}' })
  try {
    await expect(f.call('trust', { config: { server: process.execPath } }, false)).resolves.toBeNull()
    await expect(f.query('main.rs', 'fn main(){}', 'main')).rejects.toThrow(/Trust/)
    await expect(f.call('open', { path: 'external:/rust/nope/test.rs' })).rejects.toThrow()
    await expect(f.call('probe', { language: 'unknown' })).rejects.toThrow()
  } finally {
    f.close()
  }
})
test('clangd resolves overloaded C++ declarations, header paths, buffers and the standard library', async () => {
  test.skip(process.env.FEATHER_CLANG_IT !== '1')
  const text =
    '#include "api.hh"\n#include <vector>\nint main(){ /* 🌧 */ std::vector<int> x; return readSensor(1.5); }'
  const f = fixture('cpp', {
    'main.cpp': text,
    'include/api.hh': 'int readSensor(int);\nint readSensor(double);',
    'other/api.hh': 'int readSensor(double);',
  })
  try {
    await f.call('trust')
    await f.target(
      await f.query('main.cpp', text, 'readSensor'),
      'include/api.hh',
      'readSensor',
      /^int readSensor\(double\);/,
    )
    expect(await f.query('main.cpp', text, 'api.hh')).toContainEqual(
      expect.objectContaining({ path: 'include/api.hh', from: 0 }),
    )
    await f.target(
      await f.query('main.cpp', text, 'vector'),
      /^external:.*vector.*$/,
      'vector',
      /class .*vector\b/,
    )
    const edited = text.replace('readSensor(1.5)', 'readSensor(1)')
    await f.target(
      await f.query('main.cpp', edited, 'readSensor'),
      'include/api.hh',
      'readSensor',
      /^int readSensor\(int\);/,
    )
    await f.call('idle')
    await f.target(
      await f.query('main.cpp', text, 'readSensor'),
      'include/api.hh',
      'readSensor',
      /^int readSensor\(double\);/,
    )
    await f.call('stop')
    await expect(f.query('main.cpp', text, 'readSensor')).rejects.toThrow(/Trust/)
  } finally {
    f.close()
  }
})
test('clangd uses unsaved overloads on first lookup, after edits and after idle', async () => {
  test.skip(process.env.FEATHER_CLANG_IT !== '1')
  const caller = '#include "api.hh"\nint main(){return readSensor(1.5);}'
  const header = 'int readSensor(int);\nint readSensor(double);'
  const f = fixture('cpp', {
    'main.cpp': caller,
    'include/api.hh': header,
    'other/api.hh': 'int readSensor(double);',
  })
  const check = async (name: string, contents: string) => {
    const buffers = contents === header ? {} : { 'include/api.hh': contents }
    const hits = await f.query(
      'main.cpp',
      caller.replace('readSensor', name),
      name,
      'definition',
      buffers,
    )
    const from = contents.indexOf(name + '(double)')
    expect(hits).toMatchObject([{ path: 'include/api.hh', from, to: from + name.length }])
  }
  try {
    await f.call('trust')
    await check('readSensor', header)
    for (const name of ['liveSensor', 'newSensor', 'aLongerSensorName']) {
      const draft = header.replaceAll('readSensor', name)
      await check(name, draft)
      await f.call('idle')
      await check(name, draft)
      // A query from the header can sync its new text before we return to the caller.
      const reversed = draft.split('\n').reverse().join('\n')
      await f.query('include/api.hh', reversed, name, 'documentSymbol', {
        'main.cpp': caller.replace('readSensor', name),
      })
      await check(name, reversed)
      await check(name, draft)
    }
    await check('readSensor', header)
    expect(readFileSync(join(f.root, 'main.cpp'), 'utf8')).toBe(caller)
    expect(readFileSync(join(f.root, 'include/api.hh'), 'utf8')).toBe(header)
  } finally {
    f.close()
  }
})
test('rust-analyzer resolves reexports, a path crate, a real registry dependency and rust-src', async () => {
  test.skip(process.env.FEATHER_RUST_IT !== '1')
  test.setTimeout(90000)
  const text =
    'mod local;\nuse local::read as get;\nfn main(){get(); weather::report(); let _=itoa::Buffer::new(); let _=std::fs::read_to_string("test");}'
  const f = fixture('rust', {
    'Cargo.toml':
      '[package]\nname="sensor"\nversion="0.1.0"\nedition="2021"\n[dependencies]\nweather={path="./weather"}\nitoa="1"\n[workspace]\nmembers=["weather"]\n',
    'src/main.rs': text,
    'src/local.rs': 'pub use weather::report as read;\npub fn read_to_string(){}',
    'weather/Cargo.toml': '[package]\nname="weather"\nversion="0.1.0"\nedition="2021"\n',
    'weather/src/lib.rs': 'pub fn report(){}',
  })
  try {
    const model = await f.call<{ dependencies: { name: string }[] }>('trust')
    expect(
      model.dependencies.map((d) => d.name),
      JSON.stringify(model),
    ).toEqual(expect.arrayContaining(['Rust', 'itoa', 'weather']))
    await f.target(
      await f.query('src/main.rs', text, 'get'),
      'weather/src/lib.rs',
      'report',
      /pub fn report/,
    )
    await f.target(
      await f.query('src/main.rs', text, 'report'),
      'weather/src/lib.rs',
      'report',
      /pub fn report/,
    )
    await f.target(
      await f.query('src/main.rs', text, 'Buffer'),
      /^external:\/rust\/.*\/src\/lib.rs$/,
      'Buffer',
      /pub struct Buffer/,
    )
    await f.target(
      await f.query('src/main.rs', text, 'read_to_string'),
      /^external:\/rust\/.*\/std\/src\/fs.rs$/,
      'read_to_string',
      /pub fn read_to_string/,
    )
  } finally {
    f.close()
  }
})

async function authorize(p: Page) {
  await p.locator('button.reading-status').click()
  await p.getByRole('button', { name: '信任并启动' }).click()
  await expect(p.getByRole('button', { name: '停止并撤销信任' })).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(p.locator('.reading-status')).toHaveAttribute('data-reading', 'reading.ready', {
    timeout: 30000,
  })
}
test('F12 in trusted C++ picks the exact declaration and Shift+F12 returns only that overload', async ({
  page: p,
}) => {
  test.skip(process.env.FEATHER_CLANG_IT !== '1')
  await sample(p, {
    'main.cpp': '#include "api.hxx"\nint main(){ readSensor(1); return readSensor(1.5); }',
    'include/api.hxx': 'int readSensor(int);\nint readSensor(double);',
    'other/api.hxx': 'int readSensor(double);',
  })
  await authorize(p)
  await at(p, 'readSensor')
  await destination(p, 'include/api.hxx', 'int readSensor(double);', 'readSensor', 2)
  await p.keyboard.press('Shift+F12')
  await expect(p.locator('.navigation-popup [role=option]')).toHaveCount(1)
  await p.locator('.navigation-popup [role=option]').click()
  await expect(current(p)).toHaveAttribute('title', 'main.cpp')
  await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe('readSensor')
  await expect(p.locator('.status')).toContainText('行 2，列 45')
})
test('real Rust UI enters rust-src instead of a same-named local, then returns to the exact call', async ({
  page: p,
}) => {
  test.skip(process.env.FEATHER_RUST_IT !== '1')
  test.setTimeout(60000)
  await sample(p, {
    'Cargo.toml': '[package]\nname="weather"\nversion="0.1.0"\nedition="2021"\n',
    'src/main.rs': 'mod local;\nfn main(){ let _=std::fs::read_to_string("file"); }',
    'src/local.rs': 'pub fn read_to_string(){}',
  })
  await authorize(p)
  await at(p, 'read_to_string', 'click')
  await expect(current(p)).toHaveAttribute('title', /std\/src\/fs.rs$/)
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  await expect(editor(p).locator('.cm-activeLine')).toContainText('pub fn read_to_string')
  await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe('read_to_string')
  await expect(p.locator('.status')).toContainText('列 22')
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(current(p)).toHaveAttribute('title', 'src/main.rs')
  await expect(editor(p).locator('.cm-activeLine')).toContainText('std::fs::read_to_string')
  await p.keyboard.press('Alt+ArrowRight')
  await expect(current(p)).toHaveAttribute('title', /std\/src\/fs.rs$/)
  await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe('read_to_string')
})

const ecosystems = [
  {
    id: 'kotlin',
    entry: 'main.kt',
    text: 'fun main(){ println(Weather().forecast()) }',
    target: 'Weather.kt',
    body: 'class Weather { fun forecast() = 42 }',
    decl: /fun forecast\(/,
  },
  {
    id: 'ruby',
    entry: 'main.rb',
    text: "require_relative 'sensor'\nSensor.forecast\n",
    target: 'sensor.rb',
    body: 'class Sensor\n  def self.forecast\n    42\n  end\nend\n',
    decl: /def self.forecast/,
  },
  {
    id: 'shellscript',
    entry: 'main.sh',
    text: '#!/bin/bash\nsource ./weather.sh\nforecast\n',
    target: 'weather.sh',
    body: '#!/bin/bash\nforecast() { echo 42; }\n',
    decl: /^forecast\(\)/,
  },
  {
    id: 'lua',
    entry: 'main.lua',
    text: 'local api = require("weather")\nprint(api.forecast())',
    target: 'weather.lua',
    body: 'local weather = {}\nfunction weather.forecast() return 42 end\nreturn weather\n',
    decl: /function weather.forecast\(/,
  },
  {
    id: 'swift',
    entry: 'Sources/App/main.swift',
    text: 'print(forecast())',
    target: 'Sources/App/Weather.swift',
    body: 'func forecast() -> Int { return 42 }\n',
    decl: /func forecast\(/,
  },
  {
    id: 'csharp',
    entry: 'Program.cs',
    text: 'using Demo; class Program { static int Main() => Weather.Forecast(); }',
    target: 'Weather.cs',
    body: 'namespace Demo; public static class Weather { public static int Forecast() => 43; }',
    decl: /public static int Forecast/,
  },
  {
    id: 'php',
    entry: 'main.php',
    text: "<?php\nrequire 'vendor/autoload.php';\nuse Lib\\Weather;\necho Weather::forecast();",
    target: 'lib/Weather.php',
    body: '<?php\nnamespace Lib;\nclass Weather { public static function forecast(){return 42;} }',
    decl: /static function forecast/,
  },
]
for (const { id, entry, text, target, body, decl } of ecosystems)
  test(id + ' uses an installed server and real project', async () => {
    test.skip(process.env.FEATHER_ECOSYSTEMS_IT !== '1')
    test.setTimeout(90000)
    const files: Record<string, string> = { [entry]: text, [target]: body }
    if (id === 'csharp')
      files['App.csproj'] = linked.find((s) => s.language === 'C#')!.files['App.csproj']
    if (id === 'swift')
      files['Package.swift'] =
        '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name:"App",targets:[.executableTarget(name:"App")])\n'
    if (id === 'php')
      files['composer.json'] = JSON.stringify({
        name: 'app/demo',
        autoload: { 'psr-4': { 'Lib\\': 'lib/' } },
      })
    const f = fixture(id, files, id !== 'kotlin')
    const run = (cmd: string, ...args: string[]) =>
      execFileSync(cmd, args, { cwd: f.root, timeout: 45000, stdio: 'pipe' })
    try {
      if (id === 'csharp') run('dotnet', 'restore', '--ignore-failed-sources')
      if (id === 'swift') run('swift', 'build', '--disable-automatic-resolution')
      if (id === 'php') run('composer', 'dump-autoload', '--no-plugins', '--no-scripts')
      await f.call('trust')
      const word = id === 'csharp' ? 'Forecast' : 'forecast'
      const hits = await f.query(entry, text, word)
      await f.target(hits, target, word, decl)
      if (id === 'lua')
        await f.target(
          await f.query(entry, 'print(string.upper("hey"))', 'upper'),
          /^external:\/lua\/.*\/string.lua$/,
          'upper',
          /function string.upper\(/,
        )
      if (id === 'csharp')
        await f.target(
          await f.query(
            entry,
            'using System; class Program {static void Main(){Console.WriteLine(42);}}',
            'WriteLine',
          ),
          /^external:\/csharp\/.*\/System.Console.cs$/,
          'WriteLine',
          /static void WriteLine\(/,
        )
      if (id === 'swift')
        await f.target(
          await f.query(entry, 'print(Array<Int>())', 'Array'),
          /^external:\/swift\/.*Array.swiftinterface$/,
          'Array',
          /struct Array\b/,
        )
      await f.call('stop')
    } finally {
      f.close()
    }
  })

test('install is independently authorized and accepts only fixed recipes', async () => {
  test.skip(process.platform === 'win32', 'The npm install recipe needs a POSIX executable')
  const f = fixture('shellscript', { 'main.sh': 'echo ok' })
  try {
    await expect(f.call('install', {}, false)).resolves.toBeNull()
    await expect(f.call('install', { language: 'other' })).rejects.toThrow()
    await expect(f.query('main.sh', 'echo ok', 'echo')).rejects.toThrow(/Trust/)
  } finally {
    f.close()
  }
})
test('on-demand install uses a private cache and never grants trust', async () => {
  test.skip(process.env.FEATHER_INSTALL_READING_IT !== '1' || process.platform === 'win32')
  test.setTimeout(120000)
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'Feather install ')))
  const root = join(home, 'project'),
    config = join(home, 'cache')
  mkdirSync(root)
  writeFileSync(join(root, 'main.sh'), 'weather() { echo ok; }\nweather\n')
  const session = nativeSession(root, config)
  const call = (kind: string) =>
    session.request<{ server: string }>('reading_action', { request: { kind, language: 'shellscript' } })
  try {
    const result = await call('install')
    expect(result.server).toContain(config + '/tools/reading/')
    expect(execFileSync(result.server, ['--version'], { encoding: 'utf8' })).toContain('5.8.1')
    expect((await call('probe')).server).toBe(result.server)
    await expect(call('query')).rejects.toThrow(/Trust/)
  } finally {
    session.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('C compile_commands include, macro configuration, declaration and implementation', async () => {
  test.skip(process.env.FEATHER_CLANG_IT !== '1')
  const text = '#include "weather.h"\nint main(void){return forecast();}\n'
  const decl = '#ifdef WEATHER_API\nint forecast(void);\n#endif\n'
  const body = '#include "weather.h"\nint forecast(void) { return 42; }\n'
  const f = fixture('c', {
    'src/main.c': text,
    'src/lib.c': body,
    'api/weather.h': decl,
    'other/weather.h': 'int forecast(int);',
  })
  try {
    const commands = ['src/main.c', 'src/lib.c'].map((file) => ({
      directory: f.root,
      file,
      arguments: ['clang', '-std=c17', '-Iapi', '-DWEATHER_API', '-c', file],
    }))
    writeFileSync(join(f.root, 'compile_commands.json'), JSON.stringify(commands))
    await f.call('trust')
    expect(await f.query('src/main.c', text, 'weather.h')).toContainEqual(
      expect.objectContaining({ path: 'api/weather.h', from: 0, to: 0 }),
    )
    // Background indexing may still be presenting just the declaration on first open.
    await expect
      .poll(async () =>
        (await f.query('src/main.c', text, 'forecast')).some((h) => h.path === 'src/lib.c'),
      )
      .toBe(true)
    await f.target(
      await f.query('src/main.c', text, 'forecast'),
      'src/lib.c',
      'forecast',
      /^int forecast\(void\) \{ return 42;/,
    )
    await f.target(
      await f.query('src/lib.c', body, 'forecast'),
      'api/weather.h',
      'forecast',
      /^int forecast\(void\);/,
    )
    await expect
      .poll(async () =>
        (await f.query('api/weather.h', decl, 'forecast')).some((h) => h.path === 'src/lib.c'),
      )
      .toBe(true)
    await f.target(
      await f.query('api/weather.h', decl, 'forecast'),
      'src/lib.c',
      'forecast',
      /^int forecast\(void\) \{ return 42;/,
    )
  } finally {
    f.close()
  }
})
test('Cargo features, traits, associated types and implementation lookup', async () => {
  test.skip(process.env.FEATHER_RUST_IT !== '1')
  const text =
    'mod sensor;\nuse sensor::{Read, Gauge};\nfn main(){ let value = Gauge.value(); println!("{}", value); sensor::enabled(); }'
  const source =
    'pub trait Read { type Output; fn value(&self) -> Self::Output; }\npub struct Gauge;\nimpl Read for Gauge { type Output = i32; fn value(&self) -> i32 { 42 } }\n#[cfg(feature="station")]\npub fn enabled() {}'
  const f = fixture('rust', {
    'src/main.rs': text,
    'src/sensor.rs': source,
    'Cargo.toml': '[package]\nname="demo"\nversion="0.1.0"\nedition="2021"\n[features]\nstation=[]\n',
  })
  try {
    await f.call('trust', { config: { features: ['station'] } })
    await f.target(
      await f.query('src/main.rs', text, 'enabled'),
      'src/sensor.rs',
      'enabled',
      /fn enabled\(\)/,
    )
    await f.target(
      await f.query('src/main.rs', text, 'value()'),
      'src/sensor.rs',
      'value',
      /impl Read for Gauge/,
    )
    await f.target(
      await f.call<Hit[]>('query', {
        operation: 'implementation',
        path: 'src/sensor.rs',
        text: source,
        pos: source.indexOf('value') + 1,
      }),
      'src/sensor.rs',
      'value',
      /impl Read for Gauge/,
    )
  } finally {
    f.close()
  }
})
test('C# solution uses the referenced project and restored NuGet metadata', async () => {
  test.skip(!process.env.FEATHER_NUGET_IT)
  test.setTimeout(90000)
  const text =
    'using Acme;\nusing Newtonsoft.Json;\nclass App { string Run() => JsonConvert.SerializeObject(Sensor.Sample()); }'
  const csproj =
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup>'
  const f = fixture(
    'csharp',
    {
      'app/App.cs': text,
      'app/App.csproj':
        csproj +
        '<ItemGroup><ProjectReference Include="../sensors/Sensors.csproj"/><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>',
      'sensors/Sensor.cs': 'namespace Acme;\npublic class Sensor { public static int Sample() => 42; }',
      'sensors/Sensors.csproj': csproj + '</Project>',
    },
    false,
  )
  const run = (...args: string[]) => execFileSync('dotnet', args, { cwd: f.root, stdio: 'pipe' })
  try {
    run('new', 'sln', '--format', 'sln', '--name', 'Reading')
    run('sln', 'Reading.sln', 'add', 'app/App.csproj', 'sensors/Sensors.csproj')
    run('restore', '--source', 'https://api.nuget.org/v3/index.json', '-p:NuGetAudit=false')
    const state = await f.call<{ dependencies: object[] }>('trust')
    expect(state.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Newtonsoft.Json',
          version: '13.0.3',
          direct: true,
          module: 'app/App.csproj',
        }),
        expect.objectContaining({ name: 'Sensors', kind: 'workspace' }),
      ]),
    )
    await f.target(
      await f.query('app/App.cs', text, 'Sample'),
      'sensors/Sensor.cs',
      'Sample',
      /public static int Sample/,
    )
    await f.target(
      await f.query('app/App.cs', text, 'SerializeObject'),
      /^external:\/csharp\/.*\/Newtonsoft.Json.JsonConvert.cs$/,
      'SerializeObject',
      /static string.* SerializeObject\(/,
    )
  } finally {
    f.close()
  }
})

test('offline Cargo metadata follows a cached Git crate and local alias without changing the project', async () => {
  test.skip(process.env.FEATHER_RUST_IT !== '1')
  test.setTimeout(90000)
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'feather-git-dep-')))
  const repo = join(home, 'project')
  mkdirSync(join(repo, 'src'), { recursive: true })
  writeFileSync(join(repo, 'Cargo.toml'), '[package]\nname="weather"\nversion="0.4.0"\nedition="2021"\n')
  writeFileSync(join(repo, 'src/lib.rs'), 'pub fn sample<T: Copy>(value: T) -> T { value }')
  const env = {
    ...process.env,
    CARGO_HOME: join(home, 'cache'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(home, 'empty'),
  }
  const git = (...args: string[]) => execFileSync('git', args, { env, cwd: repo, stdio: 'pipe' })
  git('init', '-q')
  git('add', '.')
  git(
    '-c',
    'user.name=Feather Test',
    '-c',
    'user.email=example@example.invalid',
    'commit',
    '-qm',
    'sample',
  )
  const tool = (name: string) => execFileSync('rustup', ['which', name], { encoding: 'utf8' }).trim()
  const sdk = tool('cargo')
  const text = 'use station::sample as measure;\nfn main(){ let _ = measure(42); }'
  const f = fixture(
    'rust',
    {
      'Cargo.toml':
        '[package]\nname="app"\nversion="0.1.0"\nedition="2021"\n[dependencies]\nstation={package="weather",git="' +
        pathToFileURL(repo).href +
        '"}',
      'src/main.rs': text,
    },
    true,
    env,
  )
  try {
    execFileSync(sdk, ['fetch'], { env, cwd: f.root, stdio: 'pipe' })
    const manifest = readFileSync(join(f.root, 'Cargo.lock'), 'utf8')
    const model = await f.call<{ dependencies: object[] }>('trust', {
      config: { sdk, server: tool('rust-analyzer') },
    })
    expect(model.dependencies).toContainEqual(
      expect.objectContaining({ name: 'weather', version: '0.4.0', direct: true }),
    )
    await f.target(
      await f.query('src/main.rs', text, 'measure'),
      /^external:\/rust\/.*\/src\/lib.rs$/,
      'sample',
      /pub fn sample<T: Copy>/,
    )
    expect(readFileSync(join(f.root, 'Cargo.lock'), 'utf8')).toEqual(manifest)
  } finally {
    f.close()
    rmSync(home, { recursive: true, force: true })
  }
})
test('tool probing never launches a project executable and a failed service can be replaced', async () => {
  test.skip(process.platform === 'win32' || !process.env.FEATHER_ECOSYSTEMS_IT)
  const text = 'source ./lib.sh\nsample\n'
  const f = fixture('shellscript', {
    'main.sh': text,
    'lib.sh': 'sample() { echo ok; }\n',
    server: '#!/bin/sh\ntouch ./unwanted',
  })
  try {
    const config = { server: join(f.root, 'server') }
    chmodSync(config.server, 0o755)
    await expect(f.call('probe', { config })).resolves.toMatchObject({ server: null })
    await expect(f.call('trust', { config })).rejects.toThrow()
    expect(existsSync(join(f.root, 'unwanted'))).toBe(false)
    await f.call('trust', { config: { server: '/usr/bin/false' } })
    await expect(f.query('main.sh', text, 'sample')).rejects.toThrow()
    await f.call('trust')
    await f.target(await f.query('main.sh', text, 'sample'), 'lib.sh', 'sample', /^sample\(\)/)
  } finally {
    f.close()
  }
})
