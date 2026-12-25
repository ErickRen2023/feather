import { LanguageTools } from './LanguageTools'
import { tr, locales, languagePreference } from '../i18n'
import { useLayoutEffect, useRef, useState } from 'react'
import type { EditorState } from '@codemirror/state'
import {
  Blocks,
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Coffee,
  CodeXml,
  Check,
  Copy,
  Keyboard,
  Languages,
  Minus,
  Palette,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Trash2,
} from 'lucide-react'
import {
  defaultSettings,
  fontSize,
  lineHeightRange,
  lineHeightValue,
  themes,
  type Settings,
} from '../editor/settings'
import { plugins } from '../language/plugins'
import { bindings, shortcutLabel, usesWheel } from '../input/keymap'
import { Modal } from './Dialogs'
import { Tool } from './Icons'
import { KeymapPanel } from './KeymapPanel'
import { PythonSettings } from './Python'
import { GoSettings } from './GoSettings'
import { Toggle } from './ToolControls'
import type { Workbench } from '../workspace/workbench'
import { JdkSettings } from './JdkSettings'
import { CodePreview, type PreviewDraft } from './CodePreview'

type Props = { settings: Settings; change: (patch: Partial<Settings>) => void }
const pages = {
  general: ['settings.general', Settings2],
  font: ['settings.font', CaseSensitive],
  colors: ['settings.colors', Palette],
  services: ['reading.tools', CodeXml],
  plugins: ['settings.plugins', Blocks],
  python: ['py.settings', CodeXml],
  java: ['java.settings', Coffee],
  go: ['go.ui.settings', CodeXml],
  keymap: ['keymap.title', Keyboard],
} as const
type Page = keyof typeof pages
const enableJavaHint = 'settings.enableJava'

function General({ settings: s, change }: Props) {
  return (
    <>
      <h3>{tr('settings.general')}</h3>
      <label className="setting-row">
        {tr('settings.language')}
        <select
          aria-label={tr('settings.language')}
          value={s.language}
          onChange={(event) => change({ language: languagePreference(event.target.value) })}
        >
          <option value="system">{tr('settings.system')}</option>
          {Object.entries(locales).map(([id, name]) => (
            <option key={id} value={id} lang={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <h4>{tr('settings.editing')}</h4>
      {(
        [
          ['autoSave', tr('settings.autosave'), tr('settings.autosaveHint')],
          ['suggest', tr('settings.completion'), tr('settings.completionHint')],
          ['wrap', tr('settings.wrap'), tr('settings.wrapHint')],
          ['sticky', tr('settings.sticky'), tr('settings.stickyHint')],
          ['minimap', tr('settings.minimap'), tr('settings.minimapHint')],
        ] as const
      ).map(([key, title, detail]) => (
        <div className="setting-row" key={key}>
          <div>
            {title}
            <small>{detail}</small>
          </div>
          <Toggle label={title} checked={s[key]} toggle={() => change({ [key]: !s[key] })} />
        </div>
      ))}
      <h4>{tr('settings.navigation')}</h4>
      <div className="setting-row">
        <div>
          {tr('settings.track')}
          <small>{tr('settings.trackHint')}</small>
        </div>
        <Toggle
          label={tr('settings.track')}
          checked={s.trackCaret}
          toggle={() => change({ trackCaret: !s.trackCaret })}
        />
      </div>
      <div className="setting-row">
        <div>
          {tr('settings.arrows')}
          <small>{tr('settings.arrowsHint')}</small>
        </div>
        <Toggle
          label={tr('settings.arrows')}
          checked={s.navigationButtons}
          toggle={() => change({ navigationButtons: !s.navigationButtons })}
        />
      </div>
      <label className="setting-row">
        {tr('nav.goRelated')}
        <select
          aria-label={tr('nav.goRelated')}
          value={s.relatedScope}
          onChange={(e) => change({ relatedScope: e.target.value as Settings['relatedScope'] })}
        >
          <option value="all">{tr('settings.related')}</option>
          <option value="symbols">{tr('settings.definitions')}</option>
          <option value="files">{tr('settings.tests')}</option>
        </select>
      </label>
      <div className="setting-row">
        <div>
          {tr('settings.popup')}
          <small>{tr('settings.popupHint')}</small>
        </div>
        <Toggle
          label={tr('settings.popup')}
          checked={s.previewRelated}
          toggle={() => change({ previewRelated: !s.previewRelated })}
        />
      </div>
      <h4>{tr('settings.style')}</h4>
      <label className="setting-row">
        {tr('settings.indent')}
        <select
          aria-label={tr('settings.indent')}
          value={s.indent}
          onChange={(e) => change({ indent: Number(e.target.value) })}
        >
          {[2, 4, 8].map((n) => (
            <option key={n} value={n}>
              {tr('settings.spaces', { count: n })}
            </option>
          ))}
        </select>
      </label>
    </>
  )
}
const faces = [
  'JetBrains Mono',
  'Menlo',
  'Monaco',
  'SF Mono',
  'Courier New',
  'Fira Code',
  'Cascadia Code',
  'Consolas',
  'Source Code Pro',
  'IBM Plex Mono',
  'Iosevka',
  'DejaVu Sans Mono',
  'Liberation Mono',
]
function Fonts({ settings: s, change, draft }: Props & { draft: PreviewDraft }) {
  const [size, setSize] = useState(String(s.font))
  const [lineDraft, setLineDraft] = useState<string>()
  function updateSpacing(value: number) {
    const lineHeight = lineHeightValue(value)
    if (lineHeight !== s.lineHeight) change({ lineHeight })
  }
  const wheelKeys = bindings(s.keymap, 'larger')
    .concat(bindings(s.keymap, 'smaller'))
    .filter(usesWheel)
    .map(shortcutLabel)
    .join(' / ')
  function update(n: number) {
    const font = fontSize(n)
    setSize(String(font))
    if (font !== s.font) change({ font, zoomFont: undefined })
  }
  function reset() {
    const { font, fontFamily, fontWeight, lineHeight, ligatures, wheelZoom } = defaultSettings
    setSize(String(font))
    setLineDraft(undefined)
    change({ font, fontFamily, fontWeight, lineHeight, ligatures, wheelZoom, zoomFont: undefined })
  }
  return (
    <div className="font-settings">
      <div className="prefs-row">
        <h3>{tr('settings.font')}</h3>
        <div className="spacer" />
        <button className="prefs-link" onClick={reset}>
          <RotateCcw size={14} />
          {tr('action.reset')}
        </button>
      </div>
      <p>{tr('font.hint')}</p>
      <label className="setting-row">
        {tr('font.family')}
        <input
          aria-label={tr('font.family')}
          className="font-choice"
          list="font-names"
          value={s.fontFamily}
          onChange={(e) => change({ fontFamily: e.target.value })}
          onBlur={() => {
            if (!s.fontFamily.trim()) change({ fontFamily: defaultSettings.fontFamily })
          }}
        />
        <datalist id="font-names">
          {faces.map((f) => (
            <option key={f}>{f}</option>
          ))}
        </datalist>
      </label>
      <div className="setting-row">
        <div>
          {tr('font.size')}
          <small>8–48 px</small>
        </div>
        <div className="prefs-row">
          {s.zoomFont !== undefined && (
            <button className="prefs-link" onClick={() => change({ zoomFont: undefined })}>
              {tr('font.current', { current: s.zoomFont, size: s.font })}
            </button>
          )}
          <Tool
            icon={Minus}
            label={tr('font.decrease')}
            disabled={s.font <= 8}
            onClick={() => update(s.font - 1)}
          />
          <input
            aria-label={tr('font.size')}
            type="number"
            min="8"
            max="48"
            value={size}
            onChange={(e) => {
              const value = e.target.value
              setSize(value)
              if (Number(value) >= 8 && Number(value) <= 48)
                change({ font: fontSize(Number(value)), zoomFont: undefined })
            }}
            onBlur={() => update(Number(size) || s.font)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
          <span>px</span>
          <Tool
            icon={Plus}
            label={tr('font.increase')}
            disabled={s.font >= 48}
            onClick={() => update(s.font + 1)}
          />
        </div>
      </div>
      <div className="setting-row">
        <div>
          {tr('font.wheel')}
          <small>{wheelKeys || tr('font.wheelHint')}</small>
        </div>
        <Toggle
          label={tr('font.wheel')}
          checked={s.wheelZoom}
          toggle={() => change({ wheelZoom: !s.wheelZoom })}
        />
      </div>
      <label className="setting-row">
        {tr('font.weight')}
        <select
          aria-label={tr('font.weight')}
          value={s.fontWeight}
          onChange={(e) => change({ fontWeight: Number(e.target.value) })}
        >
          {[
            tr('font.light'),
            tr('settings.regular'),
            tr('font.medium'),
            tr('font.semibold'),
            tr('font.bold'),
          ].map((label, i) => (
            <option key={label} value={300 + 100 * i}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="setting-row">
        <label htmlFor="font-line-height">{tr('font.spacing')}</label>
        <div className="prefs-row line-height-controls">
          <input
            aria-label={tr('font.adjustSpacing')}
            type="range"
            {...lineHeightRange}
            value={s.lineHeight}
            aria-valuetext={s.lineHeight + ' ' + tr('font.multiplier')}
            onChange={(e) => {
              setLineDraft(undefined)
              updateSpacing(e.target.valueAsNumber)
            }}
          />
          <input
            id="font-line-height"
            aria-label={tr('font.spacing')}
            type="number"
            inputMode="decimal"
            {...lineHeightRange}
            value={lineDraft ?? s.lineHeight.toFixed(2)}
            onChange={(e) => {
              const value = e.target.valueAsNumber
              setLineDraft(e.target.value)
              if (value >= lineHeightRange.min && value <= lineHeightRange.max) updateSpacing(value)
            }}
            onBlur={(e) => {
              const value = e.target.valueAsNumber
              if (Number.isFinite(value)) updateSpacing(value)
              setLineDraft(undefined)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
          <span>{tr('font.multiplier')}</span>
        </div>
      </div>
      <div className="setting-row">
        {tr('font.ligatures')}
        <Toggle
          label={tr('font.ligatures')}
          checked={s.ligatures}
          toggle={() => change({ ligatures: !s.ligatures })}
        />
      </div>
      <CodePreview settings={s} draft={draft} />
    </div>
  )
}

const colors = [
  [
    'color.editor',
    [
      ['editor', 'color.background'],
      ['tok-variable', 'color.text'],
      ['line', 'color.line'],
      ['numbers', 'color.numbers'],
      ['selection', 'color.selection'],
      ['caret', 'color.cursor'],
      ['guide', 'color.guides'],
      ['blue', 'color.links'],
    ],
  ],
  [
    'color.syntax',
    [
      ['tok-keyword', 'color.keywords'],
      ['tok-function', 'color.functions'],
      ['tok-type', 'color.types'],
      ['tok-property', 'color.properties'],
      ['tok-string', 'color.strings'],
      ['tok-number', 'color.digits'],
      ['tok-comment', 'color.comments'],
      ['tok-punctuation', 'color.punctuation'],
      ['tok-heading', 'color.heading'],
    ],
  ],
  [
    'color.interface',
    [
      ['accent', 'color.accent'],
      ['selected', 'color.selected'],
      ['chrome', 'color.toolbar'],
      ['sidebar', 'color.sidebar'],
      ['fg', 'color.uiText'],
      ['title', 'color.title'],
      ['bar', 'color.tabs'],
      ['border', 'color.border'],
    ],
  ],
] as const
function ColorField({
  name,
  value,
  set,
  custom,
}: {
  name: string
  value: string
  set: (color?: string) => void
  custom: boolean
}) {
  const [draft, edit] = useState(value)
  useLayoutEffect(() => edit(value), [value])
  return (
    <div className="color-entry">
      <input
        type="color"
        aria-label={tr('color.pick', { name })}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      <span>{name}</span>
      <input
        aria-label={tr('color.value', { name })}
        type="text"
        spellCheck={false}
        maxLength={7}
        value={draft}
        onChange={(e) => {
          const v = e.target.value
          edit(v)
          if (/^#?[a-f0-9]{6}$/i.test(v)) set('#' + v.replace('#', ''))
        }}
        onBlur={() => edit(value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
      <Tool
        icon={RotateCcw}
        label={tr('color.reset', { name })}
        disabled={!custom}
        onClick={() => set()}
        size={13}
      />
    </div>
  )
}
function Colors({ settings: s, change, draft }: Props & { draft: PreviewDraft }) {
  const active = s.theme
  const current = s.customThemes.find((t) => t.id === active)
  const palette = s.palettes[active] ?? {}
  const [defaults, setDefaults] = useState<Record<string, string>>({})
  const [name, setName] = useState<string | null>(null)
  const schemes = [...themes, ...s.customThemes]
  const base = current?.base ?? active
  const probe = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const css = getComputedStyle(probe.current!)
    const values: Record<string, string> = {}
    for (const [, group] of colors)
      for (const [id] of group) {
        const hex = css.getPropertyValue('--' + (id === 'caret' ? 'accent' : id)).trim()
        values[id] =
          hex.length === 4
            ? '#' +
              hex
                .slice(1)
                .split('')
                .map((c) => c + c)
                .join('')
            : hex
      }
    setDefaults(values)
  }, [base])
  const duplicate =
    name !== null && schemes.some((t) => t.name.toLowerCase() === name.trim().toLowerCase())
  function copy() {
    if (!name?.trim() || duplicate) return
    const id = 'custom-' + Date.now()
    change({
      theme: id,
      customThemes: [...s.customThemes, { name: name.trim(), base, id }],
      palettes: { ...s.palettes, [id]: { ...palette } },
    })
    setName(null)
  }
  function reset(remove = false) {
    const palettes = { ...s.palettes }
    delete palettes[active]
    if (remove)
      change({ theme: base, customThemes: s.customThemes.filter((t) => t.id !== active), palettes })
    else change({ palettes })
  }
  return (
    <>
      <div ref={probe} className="app palette-probe" aria-hidden="true" data-theme={base} />
      <div className="prefs-row">
        <h3>{tr('settings.colors')}</h3>
        <div className="spacer" />
        <button className="prefs-link" onClick={() => setName('')}>
          <Copy size={14} />
          {tr('scheme.saveAs')}
        </button>
        <button className="prefs-link" disabled={!Object.keys(palette).length} onClick={() => reset()}>
          <RotateCcw size={14} />
          {tr('scheme.reset')}
        </button>
        {current && <Tool label={tr('scheme.delete')} icon={Trash2} onClick={() => reset(true)} />}
      </div>
      {name !== null && (
        <div className="prefs-row new-scheme">
          <input
            autoFocus
            aria-label={tr('scheme.name')}
            placeholder={tr('scheme.newName')}
            maxLength={26}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') copy()
            }}
          />
          <button onClick={() => setName(null)}>{tr('action.cancel')}</button>
          <button className="prefs-link" disabled={duplicate || !name.trim()} onClick={copy}>
            {duplicate ? tr('scheme.used') : tr('scheme.create')}
          </button>
        </div>
      )}
      <div className="schemes">
        {schemes.map((t) => {
          const seed = themes.find((v) => v.id === ('base' in t ? t.base : t.id)) ?? themes[0]
          const overrides = s.palettes[t.id] ?? {}
          return (
            <button
              key={t.id}
              aria-pressed={active === t.id}
              className={'scheme ' + (active === t.id ? 'chosen' : '')}
              onClick={() => change({ theme: t.id })}
            >
              <span className="swatches" style={{ background: overrides.editor ?? seed.colors[0] }}>
                {['tok-keyword', 'tok-function', 'tok-string'].map((id, i) => (
                  <i key={id} style={{ background: overrides[id] ?? seed.colors[i + 1] }} />
                ))}
              </span>
              <span className="truncate">{t.name}</span>
              <div className="spacer" />
              {active === t.id && <Check size={15} />}
            </button>
          )
        })}
      </div>
      <CodePreview settings={s} draft={draft} />
      {colors.map(([group, items]) => (
        <div key={group}>
          <h4>{tr(group)}</h4>
          <div className="palette-grid">
            {items.map(([id, label]) => (
              <ColorField
                key={id}
                name={tr(label)}
                custom={!!palette[id]}
                value={palette[id] ?? defaults[id] ?? '#000000'}
                set={(value) => {
                  const next = { ...palette }
                  if (value) next[id] = value
                  else delete next[id]
                  change({ palettes: { ...s.palettes, [active]: next } })
                }}
              />
            ))}
          </div>
        </div>
      ))}
    </>
  )
}

const engineLabels = { typescript: 'plugin.ts', index: 'plugin.tree', syntax: 'color.syntax' } as const
function Plugins({
  settings: s,
  change,
  open,
}: Props & { open: (page: 'java' | 'go' | 'python') => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('filter.all')
  const disabled = s.disabledPlugins
  const list = plugins.filter(
    (plugin) =>
      (filter === 'filter.all' || disabled.includes(plugin.id) === (filter === 'plugin.disabled')) &&
      [
        plugin.id,
        plugin.id === 'Java' ? ['JDK', tr('plugin.java'), tr('java.settings')].join(' ') : '',
        plugin.id === 'Python' ? 'BasedPyright Ruff venv Conda' : '',
        plugin.id === 'Go' ? ['gopls', 'goimports', tr('go.ui.settings')].join(' ') : '',
        ...plugin.extensions.map((ext) => '.' + ext),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <div className="prefs-row">
        <h3>{tr('settings.plugins')}</h3>
        <div className="spacer" />
        <small>
          {tr('plugin.enabled')} {plugins.length - disabled.length} / {plugins.length}
        </small>
        <button
          className="prefs-link"
          title={tr('plugin.allHint')}
          onClick={() => change({ disabledPlugins: disabled.length ? [] : plugins.map((p) => p.id) })}
        >
          {disabled.length ? tr('plugin.enableAll') : tr('plugin.disableAll')}
        </button>
      </div>
      <p>{tr('plugin.hint')}</p>
      <div className="prefs-row">
        <label className="prefs-field">
          <Search size={15} />
          <input
            aria-label={tr('plugin.search')}
            placeholder={tr('plugin.placeholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label={tr('plugin.filter')}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          {(['filter.all', 'plugin.enabled', 'plugin.disabled'] as const).map((t) => (
            <option key={t} value={t}>
              {tr(t)}
            </option>
          ))}
        </select>
      </div>
      <div className="scroll plugin-list">
        {list.map(({ id, extensions, engine }) => {
          const off = disabled.includes(id)
          return (
            <div key={id} className={'setting-row plugin-row' + (off ? ' disabled' : '')}>
              <span className="plugin-symbol">
                {id.length <= 3
                  ? id
                  : id.match(/[A-Z]/g)?.length === 2
                    ? id.match(/[A-Z]/g)?.join('')
                    : id.slice(0, 2)}
              </span>
              <div className="truncate">
                {id}
                <small className="truncate">
                  {id === 'Python'
                    ? 'BasedPyright · Ruff'
                    : id === 'Java'
                      ? tr('plugin.java')
                      : tr(engineLabels[engine])}
                  {extensions.length > 0 && ' · ' + extensions.map((ext) => '.' + ext).join('  ')}
                </small>
              </div>
              {id === 'Python' && (
                <button className="prefs-link" disabled={off} onClick={() => open('python')}>
                  {tr('py.settings')} <ChevronRight size={14} />
                </button>
              )}
              {(id === 'Java' || id === 'Go') && (
                <button
                  className="prefs-link"
                  disabled={off}
                  title={off ? tr(id === 'Java' ? enableJavaHint : 'go.ui.enable') : undefined}
                  onClick={() => open(id === 'Java' ? 'java' : 'go')}
                >
                  {tr(id === 'Java' ? 'plugin.javaLink' : 'go.ui.link')} <ChevronRight size={14} />
                </button>
              )}
              {id !== 'Python' && (
                <select
                  className="plugin-indent"
                  disabled={off}
                  title={id + ' · ' + tr('settings.indent')}
                  aria-label={id + ' · ' + tr('settings.indent')}
                  value={s.languageIndents[id] ?? ''}
                  onChange={(e) => {
                    const languageIndents = { ...s.languageIndents }
                    if (e.target.value) languageIndents[id] = Number(e.target.value)
                    else delete languageIndents[id]
                    change({ languageIndents })
                  }}
                >
                  <option value="">{tr('plugin.defaultIndent')}</option>
                  {[2, 4, 8].map((count) => (
                    <option key={count} value={count}>
                      {tr('settings.spaces', { count })}
                    </option>
                  ))}
                </select>
              )}
              <Toggle
                label={id}
                checked={!off}
                toggle={() =>
                  change({
                    disabledPlugins: off ? disabled.filter((name) => name !== id) : [...disabled, id],
                  })
                }
              />
            </div>
          )
        })}
        {!list.length && <p>{tr('plugin.empty')}</p>}
      </div>
    </>
  )
}
export function Preferences({
  wb,
  settings: s,
  change,
  close,
  onJdkChange,
  initialPage,
}: Props & { wb: Workbench; close: () => void; onJdkChange: () => void; initialPage: Page | 'goRun' }) {
  const [selected, select] = useState<Page>(initialPage === 'goRun' ? 'go' : initialPage)
  const draft = useRef<EditorState | null>(null)
  const [expanded, setExpanded] = useState(true)
  function disabled(id: Page) {
    return (
      (id === 'java' && s.disabledPlugins.includes('Java')) ||
      (id === 'go' && s.disabledPlugins.includes('Go')) ||
      (id === 'python' && s.disabledPlugins.includes('Python'))
    )
  }
  const page = disabled(selected) ? 'plugins' : selected
  const languagePage =
    page === 'services' || page === 'plugins' || page === 'java' || page === 'go' || page === 'python'
  const props = { settings: s, change }
  function navItem(id: Page) {
    const [label, Icon] = pages[id]
    return (
      <button
        className={page === id ? 'selected' : ''}
        aria-pressed={page === id}
        disabled={disabled(id)}
        title={
          disabled(id) && id !== 'python'
            ? tr(id === 'java' ? enableJavaHint : 'go.ui.enable')
            : undefined
        }
        onClick={() => select(id)}
      >
        <Icon size={16} />
        {tr(label)}
      </button>
    )
  }
  return (
    <Modal title={tr('settings.title')} close={close} variant="prefs">
      <div className="prefs-layout">
        <nav aria-label={tr('settings.categories')}>
          {navItem('general')}
          {navItem('font')}
          {navItem('colors')}
          <button
            id="language-support"
            className={'language-group' + (languagePage && !expanded ? ' selected' : '')}
            aria-expanded={expanded}
            aria-controls="language-pages"
            onClick={() => setExpanded(!expanded)}
          >
            <Languages size={16} />
            {tr('settings.languages')}
            <ChevronDown size={14} />
          </button>
          <div id="language-pages" role="group" aria-labelledby="language-support" hidden={!expanded}>
            {navItem('plugins')}
            {navItem('services')}
            {navItem('python')}
            {navItem('java')}
            {navItem('go')}
          </div>
          {navItem('keymap')}
        </nav>
        {languagePage && (
          <div className="settings-pane scroll list-pane" hidden={page !== 'plugins'}>
            <Plugins
              {...props}
              open={(page) => {
                setExpanded(true)
                select(page)
              }}
            />
          </div>
        )}
        {page !== 'plugins' && (
          <div key={page} className={'settings-pane scroll' + (page === 'keymap' ? ' list-pane' : '')}>
            {page === 'services' && <LanguageTools wb={wb} />}
            {page === 'general' && <General {...props} />}
            {page === 'font' && <Fonts {...props} draft={draft} />}
            {page === 'colors' && <Colors {...props} draft={draft} />}
            {page === 'go' && (
              <GoSettings wb={wb} run={initialPage === 'goRun'} key={wb.project.nativeId} />
            )}
            {page === 'python' && wb.python && <PythonSettings wb={wb} py={wb.python} />}
            {page === 'java' && <JdkSettings changed={onJdkChange} />}
            {page === 'keymap' && <KeymapPanel map={s.keymap} change={(keymap) => change({ keymap })} />}
          </div>
        )}
      </div>
    </Modal>
  )
}
