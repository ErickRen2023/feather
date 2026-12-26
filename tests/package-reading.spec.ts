import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildBridge } from './desktop'
import { fixture } from './native-fixture'

test.beforeAll(buildBridge)
test('SwiftPM resolves a type from a second target and hovers its public method', async () => {
  test.skip(process.env.FEATHER_ECOSYSTEMS_IT !== '1')
  test.setTimeout(120000)
  const entry = 'Sources/App/main.swift'
  const target = 'Sources/CoreSensor/Core.swift'
  const text = 'import CoreSensor\nprint(Weather().forecast())\n'
  const f = fixture('swift', {
    [entry]: text,
    [target]: 'public struct Weather {\n  public init(){}\n  public func forecast() -> Int { 42 }\n}',
    'Package.swift':
      '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name:"App",targets:[.executableTarget(name:"App",dependencies:["CoreSensor"]),.target(name:"CoreSensor")])\n',
  })
  try {
    execFileSync('swift', ['build', '--disable-automatic-resolution'], {
      cwd: f.root,
      timeout: 60000,
      stdio: 'pipe',
    })
    await f.call('trust')
    // SourceKit can publish the package index after the server reports ready.
    await expect(async () => {
      await f.target(
        await f.query(entry, text, 'forecast'),
        target,
        'forecast',
        /public func forecast\(\) -> Int/,
      )
    }).toPass({ timeout: 30000, intervals: [500, 1000, 2000] })
    expect(JSON.stringify(await f.query(entry, text, 'forecast', 'hover'))).toContain(
      'func forecast() -> Int',
    )
  } finally {
    f.close()
  }
})

test('Ruby LSP resolves a real gem selected by Gemfile.lock and loads the class read-only', async () => {
  const bundle = process.env.FEATHER_RUBY_BUNDLE
  test.skip(!bundle)
  test.setTimeout(90000)
  const text = 'require "logger"\nLogger.new(STDOUT)\n'
  const f = fixture('ruby', {
    'main.rb': text,
    Gemfile: readFileSync(join(bundle!, 'Gemfile'), 'utf8'),
    'Gemfile.lock': readFileSync(join(bundle!, 'Gemfile.lock'), 'utf8'),
  })
  try {
    const model = await f.call<{ dependencies: { name: string; version?: string; root: string }[] }>(
      'trust',
    )
    const dep = model.dependencies.find((d) => d.name === 'logger')
    expect(dep?.version).toBe('1.7.0')
    expect(dep?.root).toMatch(/^external:\/ruby\//)
    const hits = await f.query('main.rb', text, 'Logger')
    await f.target(hits, dep!.root + '/lib/logger/errors.rb', 'Logger', /^class Logger/)
    expect(JSON.stringify(await f.query('main.rb', text, 'Logger', 'hover'))).toContain('Logger')
  } finally {
    f.close()
  }
})

test('clangd follows CMake includes into an inherited template method in a third-party hxx', async () => {
  test.skip(process.env.FEATHER_CLANG_IT !== '1')
  const text = '#include <sensor.hxx>\nint main() { lib::Gauge g; return g.sample(42); }\n'
  const f = fixture('cpp', {
    'main.cpp': text,
    'CMakeLists.txt':
      'add_executable(app main.cpp)\ntarget_include_directories(app PRIVATE third_party/weather/include)\n',
    'third_party/weather/include/sensor.hxx':
      'namespace lib {\nstruct Base {\n  template<class T> T sample(T x) { return x; }\n};\nstruct Gauge: public Base {};\n}\n',
    'other/sensor.hxx': 'struct Base { int sample(int x); };',
  })
  try {
    await f.call('trust')
    await f.target(
      await f.query('main.cpp', text, 'sample'),
      /^external:\/cpp\/[^/]+\/sensor.hxx$/,
      'sample',
      /template<class T> T sample\(T x\)/,
    )
  } finally {
    f.close()
  }
})

test('Phpactor resolves a method inherited from a PSR-4 class using a trait', async () => {
  test.skip(process.env.FEATHER_ECOSYSTEMS_IT !== '1')
  test.setTimeout(90000)
  const text = "<?php\nrequire 'vendor/autoload.php';\nuse Lib\\Gauge;\n(new Gauge())->forecast();"
  const f = fixture('php', {
    'main.php': text,
    'composer.json': JSON.stringify({ name: 'app/demo', autoload: { 'psr-4': { 'Lib\\': 'lib/' } } }),
    'lib/Forecast.php':
      '<?php\nnamespace Lib;\ntrait Forecast {\n  public function forecast(): int { return 42; }\n}',
    'lib/Sensor.php': '<?php\nnamespace Lib;\nclass Sensor { use Forecast; }',
    'lib/Gauge.php': '<?php\nnamespace Lib;\nclass Gauge extends Sensor {}',
  })
  try {
    execFileSync('composer', ['dump-autoload', '--no-plugins', '--no-scripts'], {
      cwd: f.root,
      timeout: 30000,
      stdio: 'pipe',
    })
    await f.call('trust')
    await f.target(
      await f.query('main.php', text, 'forecast'),
      'lib/Forecast.php',
      'forecast',
      /public function forecast\(\): int/,
    )
  } finally {
    f.close()
  }
})
