import { useState, useEffect } from 'react'
import { tr } from '../i18n'
import type { Jdk } from '../language/java'
import {
  detectMaven,
  mavenLabel,
  mavenSettings,
  type Config,
  type Installation,
} from '../workspace/maven'

export function MavenSettings({ entries, changed }: { entries: Jdk[]; changed: () => void }) {
  const [config, set] = useState<Config>()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [detected, setDetected] = useState<Installation>()
  const [scanError, setScanError] = useState('')
  const [scanning, setScanning] = useState(false)
  async function scan() {
    setScanning(true)
    setScanError('')
    try {
      setDetected(await detectMaven())
    } catch (e) {
      setDetected(undefined)
      setScanError(String(e))
    } finally {
      setScanning(false)
    }
  }
  useEffect(() => {
    mavenSettings().then(set, (e) => setError(String(e)))
    void scan()
  }, [])
  return (
    <section className="maven-settings">
      <div className="maven-scan">
        <h3>Maven</h3>
        <button className="prefs-link" disabled={scanning} onClick={() => void scan()}>
          {tr('maven.scan')}
        </button>
      </div>
      {scanError && <p role="alert">{scanError}</p>}
      {detected && (
        <div className="maven-detected" role="status">
          <strong>{mavenLabel(detected)}</strong>
          {detected.path && <small>{detected.path}</small>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {config && (
        <form
          onChange={() => setSaved(false)}
          onSubmit={async (e) => {
            e.preventDefault()
            try {
              await mavenSettings(config)
              changed()
              setSaved(true)
              setError('')
            } catch (e) {
              setError(String(e))
            }
          }}
        >
          <p>{tr('maven.hint')}</p>
          {(['home', 'settings', 'repository', 'profiles'] as const).map((key) => (
            <label className="setting-row" key={key}>
              {tr(`maven.${key}`)}
              <input
                value={config[key]}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => set({ ...config, [key]: e.target.value })}
              />
            </label>
          ))}
          <div className="setting-row">
            <label htmlFor="maven-jdk">{tr('maven.jdk')}</label>
            <select
              id="maven-jdk"
              value={config.jdk ?? ''}
              onChange={(e) => set({ ...config, jdk: e.target.value || null })}
            >
              <option value="">{tr('maven.follow')}</option>
              {entries
                .filter((e) => e.info)
                .map((e) => (
                  <option key={e.home} value={e.home}>
                    {e.name || e.display}
                  </option>
                ))}
            </select>
          </div>
          <button type="submit" className="jdk-add">
            {tr(saved ? 'maven.saved' : 'maven.save')}
          </button>
        </form>
      )}
    </section>
  )
}
