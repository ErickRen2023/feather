import { useLayoutEffect, useRef, useState } from 'react'
import {
  Blocks,
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Coffee,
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
import { JdkSettings } from './JdkSettings'

type Props = { settings: Settings; change: (patch: Partial<Settings>) => void }
const pages = {
  general: ['常规', Settings2],
  font: ['字体', CaseSensitive],
  colors: ['配色方案', Palette],
  plugins: ['语言插件', Blocks],
  java: ['Java 语言设置', Coffee],
  keymap: ['快捷键', Keyboard],
} as const
type Page = keyof typeof pages
const enableJavaHint = '请先在「语言插件」中启用 Java'

function Toggle({ checked, label, toggle }: { checked: boolean; label: string; toggle: () => void }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="prefs-toggle"
      onClick={toggle}
    >
      <span className={'toggle ' + (checked ? 'checked' : '')} />
    </button>
  )
}
function General({ settings: s, change }: Props) {
  return (
    <>
      <h3>常规</h3>
      <h4>编辑</h4>
      {(
        [
          ['autoSave', '自动保存', '停止输入 0.5 秒后保存，切换文件时立即保存'],
          ['suggest', '输入时自动补全', '根据当前语言和项目符号显示候选项'],
          ['wrap', '自动换行', '长行在编辑器边缘折行显示'],
          ['sticky', '类与方法吸顶', '滚动时固定外层声明，点击可返回定义'],
          ['minimap', '显示代码缩略图', '在编辑区右侧预览整个文件'],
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
      <h4>代码导航</h4>
      <div className="setting-row">
        <div>
          记录光标位置<small>返回和前进可定位到同一个文件中的行与列</small>
        </div>
        <Toggle
          label="记录光标位置"
          checked={s.trackCaret}
          toggle={() => change({ trackCaret: !s.trackCaret })}
        />
      </div>
      <div className="setting-row">
        <div>
          显示返回和前进按钮<small>在搜索框左侧显示导航箭头</small>
        </div>
        <Toggle
          label="显示返回和前进按钮"
          checked={s.navigationButtons}
          toggle={() => change({ navigationButtons: !s.navigationButtons })}
        />
      </div>
      <label className="setting-row">
        跳转到相关代码
        <select
          aria-label="跳转到相关代码"
          value={s.relatedScope}
          onChange={(e) => change({ relatedScope: e.target.value as Settings['relatedScope'] })}
        >
          <option value="all">符号和关联文件</option>
          <option value="symbols">定义、实现与引用</option>
          <option value="files">同名源文件与测试</option>
        </select>
      </label>
      <div className="setting-row">
        <div>
          始终预览相关代码<small>只有一处匹配时也显示候选框</small>
        </div>
        <Toggle
          label="始终预览相关代码"
          checked={s.previewRelated}
          toggle={() => change({ previewRelated: !s.previewRelated })}
        />
      </div>
      <h4>代码样式</h4>
      <label className="setting-row">
        缩进宽度
        <select
          aria-label="缩进宽度"
          value={s.indent}
          onChange={(e) => change({ indent: Number(e.target.value) })}
        >
          {[2, 4, 8].map((n) => (
            <option key={n} value={n}>
              {n} 个空格
            </option>
          ))}
        </select>
      </label>
    </>
  )
}
function Preview() {
  return (
    <div className="code-preview" aria-label="代码预览">
      <div>
        <i>1</i>
        <span className="tok-comment">// 城市天气</span>
      </div>
      <div>
        <i>2</i>
        <span className="tok-keyword">function</span> <span className="tok-function">forecast</span>
        (city: <span className="tok-type">string</span>) {'{'}
      </div>
      <div>
        <i>3</i>
        {'  '}
        <span className="tok-keyword">return</span> city <span className="tok-punctuation">!==</span>{' '}
        <span className="tok-string">"Tokyo"</span> ? <span className="tok-number">22</span> :{' '}
        <span className="tok-number">18</span>
      </div>
      <div>
        <i>4</i>
        {'}'}
      </div>
    </div>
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
function Fonts({ settings: s, change }: Props) {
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
        <h3>字体</h3>
        <div className="spacer" />
        <button className="prefs-link" onClick={reset}>
          <RotateCcw size={14} />
          恢复默认
        </button>
      </div>
      <p>可以输入任意已安装字体的名称。找不到时将使用 JetBrains Mono。</p>
      <label className="setting-row">
        编辑器字体
        <input
          aria-label="编辑器字体"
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
          字体大小
          <small>8–48 px</small>
        </div>
        <div className="prefs-row">
          {s.zoomFont !== undefined && (
            <button className="prefs-link" onClick={() => change({ zoomFont: undefined })}>
              当前 {s.zoomFont} px · 恢复到 {s.font} px
            </button>
          )}
          <Tool
            icon={Minus}
            label="减小字号"
            disabled={s.font <= 8}
            onClick={() => update(s.font - 1)}
          />
          <input
            aria-label="字体大小"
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
            label="增大字号"
            disabled={s.font >= 48}
            onClick={() => update(s.font + 1)}
          />
        </div>
      </div>
      <div className="setting-row">
        <div>
          滚轮调整字号
          <small>{wheelKeys || '可在「快捷键」中绑定滚轮操作'}</small>
        </div>
        <Toggle
          label="滚轮调整字号"
          checked={s.wheelZoom}
          toggle={() => change({ wheelZoom: !s.wheelZoom })}
        />
      </div>
      <label className="setting-row">
        字重
        <select
          aria-label="字重"
          value={s.fontWeight}
          onChange={(e) => change({ fontWeight: Number(e.target.value) })}
        >
          {['细体', '常规', '中等', '半粗', '粗体'].map((label, i) => (
            <option key={label} value={300 + 100 * i}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="setting-row">
        <label htmlFor="font-line-height">
          行距
          <small>
            {lineHeightRange.min}–{lineHeightRange.max} 倍
          </small>
        </label>
        <div className="prefs-row line-height-controls">
          <input
            aria-label="调整行距"
            type="range"
            {...lineHeightRange}
            value={s.lineHeight}
            aria-valuetext={s.lineHeight + ' 倍'}
            onChange={(e) => {
              setLineDraft(undefined)
              updateSpacing(e.target.valueAsNumber)
            }}
          />
          <input
            id="font-line-height"
            aria-label="行距"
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
          <span>倍</span>
        </div>
      </div>
      <div className="setting-row">
        字体连字
        <Toggle
          label="字体连字"
          checked={s.ligatures}
          toggle={() => change({ ligatures: !s.ligatures })}
        />
      </div>
      <Preview />
    </div>
  )
}

const colors = [
  [
    '编辑器',
    [
      ['editor', '背景'],
      ['tok-variable', '默认文本'],
      ['line', '当前行'],
      ['numbers', '行号'],
      ['selection', '选区'],
      ['caret', '光标'],
      ['guide', '缩进线'],
      ['blue', '链接'],
    ],
  ],
  [
    '语法高亮',
    [
      ['tok-keyword', '关键字'],
      ['tok-function', '函数'],
      ['tok-type', '类型'],
      ['tok-property', '属性'],
      ['tok-string', '字符串'],
      ['tok-number', '数字'],
      ['tok-comment', '注释'],
      ['tok-punctuation', '标点'],
      ['tok-heading', '标题'],
    ],
  ],
  [
    '界面',
    [
      ['accent', '强调色'],
      ['selected', '选中项'],
      ['chrome', '工具栏'],
      ['sidebar', '侧栏'],
      ['fg', '界面文字'],
      ['title', '标题文字'],
      ['bar', '标签栏'],
      ['border', '分隔线'],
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
        aria-label={name + '取色'}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      <span>{name}</span>
      <input
        aria-label={name + '颜色'}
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
        label={'恢复' + name + '颜色'}
        disabled={!custom}
        onClick={() => set()}
        size={13}
      />
    </div>
  )
}
function Colors({ settings: s, change }: Props) {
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
        <h3>配色方案</h3>
        <div className="spacer" />
        <button className="prefs-link" onClick={() => setName('')}>
          <Copy size={14} />
          另存为…
        </button>
        <button className="prefs-link" disabled={!Object.keys(palette).length} onClick={() => reset()}>
          <RotateCcw size={14} />
          还原配色
        </button>
        {current && <Tool label="删除自定义方案" icon={Trash2} onClick={() => reset(true)} />}
      </div>
      {name !== null && (
        <div className="prefs-row new-scheme">
          <input
            autoFocus
            aria-label="方案名称"
            placeholder="新方案名称"
            maxLength={26}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') copy()
            }}
          />
          <button onClick={() => setName(null)}>取消</button>
          <button className="prefs-link" disabled={duplicate || !name.trim()} onClick={copy}>
            {duplicate ? '名称已使用' : '创建方案'}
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
      <Preview />
      {colors.map(([group, items]) => (
        <div key={group}>
          <h4>{group}</h4>
          <div className="palette-grid">
            {items.map(([id, label]) => (
              <ColorField
                key={id}
                name={label}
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

const engineLabels = { typescript: 'TypeScript 语言服务', index: '语法树与符号索引', syntax: '语法高亮' }
function Plugins({ settings: s, change, openJava }: Props & { openJava: () => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('全部')
  const disabled = s.disabledPlugins
  const list = plugins.filter(
    (plugin) =>
      (filter === '全部' || disabled.includes(plugin.id) === (filter === '已停用')) &&
      [
        plugin.id,
        plugin.id === 'Java' ? 'JDK Java 解析器 Java 语言设置' : '',
        ...plugin.extensions.map((ext) => '.' + ext),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <div className="prefs-row">
        <h3>语言插件</h3>
        <div className="spacer" />
        <small>
          已启用 {plugins.length - disabled.length} / {plugins.length}
        </small>
        <button
          className="prefs-link"
          title="对所有语言插件生效，包括未显示的插件"
          onClick={() => change({ disabledPlugins: disabled.length ? [] : plugins.map((p) => p.id) })}
        >
          {disabled.length ? '全部开启' : '全部关闭'}
        </button>
      </div>
      <p>按需加载。停用后，对应文件可继续按纯文本编辑和保存。</p>
      <div className="prefs-row">
        <label className="prefs-field">
          <Search size={15} />
          <input
            aria-label="搜索语言插件"
            placeholder="搜索语言或扩展名"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select aria-label="筛选插件" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {['全部', '已启用', '已停用'].map((t) => (
            <option key={t}>{t}</option>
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
                  {id === 'Java' ? 'Java 解析器' : engineLabels[engine]}
                  {extensions.length > 0 && ' · ' + extensions.map((ext) => '.' + ext).join('  ')}
                </small>
              </div>
              {id === 'Java' && (
                <button
                  className="prefs-link"
                  disabled={off}
                  title={off ? enableJavaHint : undefined}
                  onClick={openJava}
                >
                  前往 Java 语言设置 <ChevronRight size={14} />
                </button>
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
        {!list.length && <p>没有符合条件的语言插件</p>}
      </div>
    </>
  )
}
export function Preferences({
  settings: s,
  change,
  close,
  onJdkChange,
  initialPage,
}: Props & { close: () => void; onJdkChange: () => void; initialPage: Page }) {
  const [selected, select] = useState<Page>(initialPage)
  const [expanded, setExpanded] = useState(true)
  const javaDisabled = s.disabledPlugins.includes('Java')
  const page = selected === 'java' && javaDisabled ? 'plugins' : selected
  const languagePage = page === 'plugins' || page === 'java'
  const props = { settings: s, change }
  function navItem(id: Page) {
    const [label, Icon] = pages[id]
    const disabled = id === 'java' && javaDisabled
    return (
      <button
        className={page === id ? 'selected' : ''}
        aria-pressed={page === id}
        disabled={disabled}
        title={disabled ? enableJavaHint : undefined}
        onClick={() => select(id)}
      >
        <Icon size={16} />
        {label}
      </button>
    )
  }
  return (
    <Modal title="编辑器设置" close={close} variant="prefs">
      <div className="prefs-layout">
        <nav aria-label="设置分类">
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
            语言支持
            <ChevronDown size={14} />
          </button>
          <div id="language-pages" role="group" aria-labelledby="language-support" hidden={!expanded}>
            {navItem('plugins')}
            {navItem('java')}
          </div>
          {navItem('keymap')}
        </nav>
        {languagePage && (
          <div className="settings-pane scroll list-pane" hidden={page !== 'plugins'}>
            <Plugins
              {...props}
              openJava={() => {
                setExpanded(true)
                select('java')
              }}
            />
          </div>
        )}
        {page !== 'plugins' && (
          <div key={page} className={'settings-pane scroll' + (page === 'keymap' ? ' list-pane' : '')}>
            {page === 'general' && <General {...props} />}
            {page === 'font' && <Fonts {...props} />}
            {page === 'colors' && <Colors {...props} />}
            {page === 'java' && <JdkSettings changed={onJdkChange} />}
            {page === 'keymap' && <KeymapPanel map={s.keymap} change={(keymap) => change({ keymap })} />}
          </div>
        )}
      </div>
    </Modal>
  )
}
